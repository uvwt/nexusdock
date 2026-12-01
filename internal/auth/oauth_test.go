package auth

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/uvwt/nexusdock/internal/core"
)

func TestOAuthAuthorizationCodeAndRefreshRotation(t *testing.T) {
	service, _, clock := newWebAuthTestService(t)
	ctx := t.Context()
	if err := service.InitializeAdmin(ctx, "owner", "correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	session, err := service.Login(ctx, "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	oauth := NewOAuthService(service.db)
	oauth.now = clock.Now
	client, err := oauth.RegisterClient(ctx, OAuthClientRegistration{
		Name: "Test MCP", RedirectURIs: []string{"https://client.example/callback"},
		GrantTypes: []string{"authorization_code", "refresh_token"}, ResponseTypes: []string{"code"},
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier := "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
	digest := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(digest[:])
	resource := "https://nexus.example/mcp"
	code, err := oauth.IssueAuthorizationCode(ctx, OAuthAuthorizationInput{
		ClientID: client.ID, UserID: session.Session.UserID, RedirectURI: client.RedirectURIs[0],
		CodeChallenge: challenge, Resource: resource, Scope: "mcp",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], "wrong-verifier-value-that-is-long-enough-ABCDEFG", resource); err == nil {
		t.Fatal("wrong PKCE verifier was accepted")
	}
	issued, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], verifier, resource)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], "wrong-verifier-value-that-is-long-enough-ABCDEFG", resource); err == nil {
		t.Fatal("authorization code replay with wrong PKCE verifier was accepted")
	}
	if _, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, resource); err != nil {
		t.Fatalf("invalid replay attempt revoked token family: %v", err)
	}
	if _, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], verifier, resource); err == nil {
		t.Fatal("authorization code was reusable")
	}
	if _, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, resource); err == nil {
		t.Fatal("authorization code replay did not revoke the issued token family")
	}

	// 使用新的授权码继续验证正常 refresh 生命周期，避免 replay 吊销影响后续断言。
	code, err = oauth.IssueAuthorizationCode(ctx, OAuthAuthorizationInput{
		ClientID: client.ID, UserID: session.Session.UserID, RedirectURI: client.RedirectURIs[0],
		CodeChallenge: challenge, Resource: resource, Scope: "mcp",
	})
	if err != nil {
		t.Fatal(err)
	}
	issued, err = oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], verifier, resource)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, "https://nexus.example/v1/system/status"); err == nil {
		t.Fatal("MCP token escaped its resource binding")
	}
	rotated, err := oauth.Refresh(ctx, client.ID, issued.RefreshToken, resource)
	if err != nil {
		t.Fatal(err)
	}
	if rotated.RefreshToken == issued.RefreshToken || rotated.AccessToken == issued.AccessToken {
		t.Fatal("refresh did not rotate both tokens")
	}
	if _, err := oauth.AuthenticateAccess(ctx, rotated.AccessToken, resource); err != nil {
		t.Fatalf("rotated access token rejected before replay: %v", err)
	}
	// 刷新后的 60s 宽限窗口内，上一代 access token 仍允许放行在途 MCP 请求。
	if _, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, resource); err != nil {
		t.Fatalf("previous access token rejected within grace window: %v", err)
	}
	// 超过 30s 刷新宽限窗口后，重放旧 refresh token 必须立即吊销整条 Grant。
	clock.Advance(oauthPreviousRefreshGraceTTL + time.Second)
	if _, err := oauth.Refresh(ctx, client.ID, issued.RefreshToken, resource); err == nil {
		t.Fatal("old refresh token remained usable")
	}
	if _, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, resource); err == nil {
		t.Fatal("old access token remained usable after refresh rotation")
	}
	if _, err := oauth.AuthenticateAccess(ctx, rotated.AccessToken, resource); err == nil {
		t.Fatal("refresh token replay did not revoke the rotated access token")
	}
	if _, err := oauth.Refresh(ctx, client.ID, rotated.RefreshToken, resource); err == nil {
		t.Fatal("refresh token replay did not revoke the token family")
	}
}

func TestOAuthRegistrationPrunesIdleClientsAndEnforcesLimit(t *testing.T) {
	service, _, _ := newWebAuthTestService(t)
	oauth := NewOAuthService(service.db)
	ctx := t.Context()
	fixed := time.Date(2026, 8, 24, 6, 0, 0, 0, time.UTC)
	oauth.now = func() time.Time { return fixed }

	idle, err := oauth.RegisterClient(ctx, OAuthClientRegistration{RedirectURIs: []string{"https://idle.example/callback"}})
	if err != nil {
		t.Fatal(err)
	}
	oauth.now = func() time.Time { return fixed.Add(oauthClientIdleTTL + time.Second) }
	if _, err := oauth.RegisterClient(ctx, OAuthClientRegistration{RedirectURIs: []string{"https://active.example/callback"}}); err != nil {
		t.Fatal(err)
	}
	var idleCount int
	if err := service.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM oauth_clients WHERE id = ?`, idle.ID).Scan(&idleCount); err != nil {
		t.Fatal(err)
	}
	if idleCount != 0 {
		t.Fatal("idle OAuth client was not pruned")
	}

	for i := 1; i < oauthClientLimit; i++ {
		if _, err := oauth.RegisterClient(ctx, OAuthClientRegistration{RedirectURIs: []string{"https://client.example/callback"}}); err != nil {
			t.Fatalf("fill OAuth client capacity at %d: %v", i, err)
		}
	}
	if _, err := oauth.RegisterClient(ctx, OAuthClientRegistration{RedirectURIs: []string{"https://overflow.example/callback"}}); !errors.Is(err, ErrOAuthClientLimit) {
		t.Fatalf("registration over capacity err=%v want=%v", err, ErrOAuthClientLimit)
	}
}

func TestOAuthRegistrationRedirectPolicy(t *testing.T) {
	service, _, _ := newWebAuthTestService(t)
	oauth := NewOAuthService(service.db)
	for _, redirect := range []string{"http://example.com/callback", "javascript:alert(1)", "https://user@example.com/callback", "otherapp://mcp/oauth/callback"} {
		if _, err := oauth.RegisterClient(t.Context(), OAuthClientRegistration{RedirectURIs: []string{redirect}}); err == nil {
			t.Fatalf("unsafe redirect accepted: %s", redirect)
		}
	}
	if _, err := oauth.RegisterClient(t.Context(), OAuthClientRegistration{RedirectURIs: []string{"http://127.0.0.1:8787/callback"}}); err != nil {
		t.Fatalf("loopback redirect rejected: %v", err)
	}
	for _, redirect := range []string{"grokbot://mcp/oauth/callback", "cursor://anysphere.cursor-mcp/oauth/callback"} {
		if _, err := oauth.RegisterClient(t.Context(), OAuthClientRegistration{RedirectURIs: []string{redirect}}); err != nil {
			t.Fatalf("known desktop callback rejected: %s: %v", redirect, err)
		}
	}
}

func TestEquivalentResourceURINormalizesHostAndDefaultPort(t *testing.T) {
	for _, pair := range [][2]string{
		{"HTTPS://NEXUS.EXAMPLE/mcp", "https://nexus.example/mcp"},
		{"https://nexus.example:443/mcp", "https://nexus.example/mcp"},
		{"http://LOCALHOST:80/mcp", "http://localhost/mcp"},
	} {
		if !EquivalentResourceURI(pair[0], pair[1]) {
			t.Fatalf("resources should be equivalent: %q %q", pair[0], pair[1])
		}
	}
	for _, pair := range [][2]string{
		{"https://nexus.example/mcp", "https://nexus.example/other"},
		{"https://user@nexus.example/mcp", "https://nexus.example/mcp"},
		{"https://nexus.example/mcp?a=1", "https://nexus.example/mcp"},
	} {
		if EquivalentResourceURI(pair[0], pair[1]) {
			t.Fatalf("resources should differ: %q %q", pair[0], pair[1])
		}
	}
}

func TestPasswordChangeRevokesOAuthGrant(t *testing.T) {
	service, _, _ := newWebAuthTestService(t)
	ctx := t.Context()
	if err := service.InitializeAdmin(ctx, "owner", "correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	loggedIn, err := service.Login(ctx, "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	oauth := NewOAuthService(service.db)
	client, err := oauth.RegisterClient(ctx, OAuthClientRegistration{RedirectURIs: []string{"https://client.example/callback"}})
	if err != nil {
		t.Fatal(err)
	}
	verifier := "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
	digest := sha256.Sum256([]byte(verifier))
	code, err := oauth.IssueAuthorizationCode(ctx, OAuthAuthorizationInput{ClientID: client.ID, UserID: loggedIn.Session.UserID, RedirectURI: client.RedirectURIs[0], CodeChallenge: base64.RawURLEncoding.EncodeToString(digest[:]), Resource: "https://nexus.example/mcp"})
	if err != nil {
		t.Fatal(err)
	}
	issued, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], verifier, "https://nexus.example/mcp")
	if err != nil {
		t.Fatal(err)
	}
	if err := service.UpdateSecret(ctx, loggedIn.Session.UserID, "correct horse battery staple", "another correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	if _, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, "https://nexus.example/mcp"); err == nil {
		t.Fatal("OAuth grant survived administrator password change")
	}
}

type oauthTestFixture struct {
	service  *Service
	oauth    *OAuthService
	clock    *authTestClock
	client   OAuthClient
	userID   string
	resource string
	logs     *bytes.Buffer
}

func newOAuthGraceTestFixture(t *testing.T) *oauthTestFixture {
	t.Helper()
	service, _, clock := newWebAuthTestService(t)
	ctx := t.Context()
	if err := service.InitializeAdmin(ctx, "owner", "correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	loggedIn, err := service.Login(ctx, "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	oauth := NewOAuthServiceWithLogger(service.db, logger)
	oauth.now = clock.Now
	client, err := oauth.RegisterClient(ctx, OAuthClientRegistration{
		Name:          "Gemini Web MCP",
		RedirectURIs:  []string{"https://client.example/callback"},
		GrantTypes:    []string{"authorization_code", "refresh_token"},
		ResponseTypes: []string{"code"},
	})
	if err != nil {
		t.Fatal(err)
	}
	return &oauthTestFixture{
		service:  service,
		oauth:    oauth,
		clock:    clock,
		client:   client,
		userID:   loggedIn.Session.UserID,
		resource: "https://nexus.example/mcp",
		logs:     &logBuf,
	}
}

func (f *oauthTestFixture) issueInitialTokens(t *testing.T) OAuthIssuedTokens {
	t.Helper()
	ctx := t.Context()
	verifier := "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
	digest := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(digest[:])
	code, err := f.oauth.IssueAuthorizationCode(ctx, OAuthAuthorizationInput{
		ClientID:      f.client.ID,
		UserID:        f.userID,
		RedirectURI:   f.client.RedirectURIs[0],
		CodeChallenge: challenge,
		Resource:      f.resource,
		Scope:         "mcp",
	})
	if err != nil {
		t.Fatal(err)
	}
	issued, err := f.oauth.ExchangeAuthorizationCode(ctx, f.client.ID, code, f.client.RedirectURIs[0], verifier, f.resource)
	if err != nil {
		t.Fatal(err)
	}
	return issued
}

func TestOAuthPreviousAccessTokenGraceWindowAndOriginalTTLBound(t *testing.T) {
	t.Run("宽限期内放行且超60秒拒绝", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		initial := f.issueInitialTokens(t)

		// 在原 TTL 仍充裕时触发刷新：旧 access token 获得完整 60s 宽限窗口。
		f.clock.Advance(5 * time.Minute)
		rotated, err := f.oauth.Refresh(ctx, f.client.ID, initial.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("refresh: %v", err)
		}

		f.clock.Advance(59 * time.Second)
		if _, err := f.oauth.AuthenticateAccess(ctx, initial.AccessToken, f.resource); err != nil {
			t.Fatalf("previous access token should succeed at +59s: %v", err)
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, rotated.AccessToken, f.resource); err != nil {
			t.Fatalf("current access token should succeed: %v", err)
		}

		// 到达 60s 宽限边界后，上一代 access token 立即失效，当前 access token 仍有效。
		f.clock.Advance(time.Second)
		if _, err := f.oauth.AuthenticateAccess(ctx, initial.AccessToken, f.resource); err == nil {
			t.Fatal("previous access token remained valid after 60s grace window")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, rotated.AccessToken, f.resource); err != nil {
			t.Fatalf("current access token should stay valid after previous grace expired: %v", err)
		}
	})

	t.Run("宽限期绝不延长旧access原TTL且撤销后全部立失", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		initial := f.issueInitialTokens(t)

		// 距离旧 access token 原始 1h 过期仅剩 20s 时刷新，宽限必须截断在原过期时刻。
		f.clock.Advance(oauthAccessTokenTTL - 20*time.Second)
		rotated, err := f.oauth.Refresh(ctx, f.client.ID, initial.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("refresh near old TTL: %v", err)
		}
		f.clock.Advance(19 * time.Second)
		if _, err := f.oauth.AuthenticateAccess(ctx, initial.AccessToken, f.resource); err != nil {
			t.Fatalf("previous access token should succeed 1s before original TTL: %v", err)
		}
		f.clock.Advance(time.Second)
		if _, err := f.oauth.AuthenticateAccess(ctx, initial.AccessToken, f.resource); err == nil {
			t.Fatal("previous access token exceeded its original TTL via grace window")
		}

		// 再次刷新使 rotated.AccessToken 进入宽限期，然后撤销用户授权，验证新旧 access 全部立即失效。
		f.clock.Advance(2 * time.Minute)
		third, err := f.oauth.Refresh(ctx, f.client.ID, rotated.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("second refresh: %v", err)
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, rotated.AccessToken, f.resource); err != nil {
			t.Fatalf("rotated access token should be valid in grace before revoke: %v", err)
		}
		if err := f.oauth.RevokeUserGrants(ctx, f.userID); err != nil {
			t.Fatalf("revoke user grants: %v", err)
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, third.AccessToken, f.resource); err == nil {
			t.Fatal("current access token remained valid after grant revocation")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, rotated.AccessToken, f.resource); err == nil {
			t.Fatal("grace-window previous access token remained valid after grant revocation")
		}
	})
}

func TestOAuthPreviousRefreshTokenGraceConvergenceAndLimit(t *testing.T) {
	t.Run("30秒内紧邻上一代允许一次安全收敛并推进新一轮额度", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		r0 := f.issueInitialTokens(t)

		// 正常轮换 R0 -> R1。
		f.clock.Advance(5 * time.Minute)
		r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("normal refresh R0->R1: %v", err)
		}

		// 10s 后断包重试再次提交 R0：宽限期内安全收敛为 R2，不吊销 Grant。
		f.clock.Advance(10 * time.Second)
		r2, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("grace refresh with R0 failed: %v", err)
		}
		if r2.AccessToken == r1.AccessToken || r2.RefreshToken == r1.RefreshToken || r2.RefreshToken == r0.RefreshToken {
			t.Fatal("grace convergence did not issue a fresh token pair")
		}
		// 收敛后新 access(A2) 与刚才签发被取代的 access(A1) 在宽限期内均可放行。
		if _, err := f.oauth.AuthenticateAccess(ctx, r2.AccessToken, f.resource); err != nil {
			t.Fatalf("converged access token rejected: %v", err)
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r1.AccessToken, f.resource); err != nil {
			t.Fatalf("superseded in-flight access token rejected within grace window: %v", err)
		}

		// 数据库中绝不能存储任何明文 token。
		var storedRows int
		for _, raw := range []string{r0.AccessToken, r0.RefreshToken, r1.AccessToken, r1.RefreshToken, r2.AccessToken, r2.RefreshToken} {
			if err := f.service.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM oauth_grants
				WHERE access_token_hash = ? OR refresh_token_hash = ? OR previous_access_token_hash = ? OR previous_refresh_token_hash = ?`,
				raw, raw, raw, raw).Scan(&storedRows); err != nil {
				t.Fatal(err)
			}
			if storedRows != 0 {
				t.Fatal("plaintext OAuth token was persisted in oauth_grants")
			}
		}

		// 客户端保存收敛后的 R2 并进行下一轮正常刷新 R2 -> R3，应重置宽限计数并允许 R2 享有新一次宽限。
		f.clock.Advance(2 * time.Minute)
		r3, err := f.oauth.Refresh(ctx, f.client.ID, r2.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("next normal refresh R2->R3: %v", err)
		}
		f.clock.Advance(5 * time.Second)
		r4, err := f.oauth.Refresh(ctx, f.client.ID, r2.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("fresh grace convergence for R2 failed: %v", err)
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r4.AccessToken, f.resource); err != nil {
			t.Fatalf("R4 access token rejected: %v", err)
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r3.AccessToken, f.resource); err != nil {
			t.Fatalf("R3 access token should remain valid within 60s grace: %v", err)
		}
	})

	t.Run("同一轮超出宽限次数上限立即吊销整条Grant", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		r0 := f.issueInitialTokens(t)

		f.clock.Advance(time.Minute)
		r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatal(err)
		}
		// 第 1 次宽限重试成功收敛。
		f.clock.Advance(5 * time.Second)
		r2, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatalf("first grace retry failed: %v", err)
		}
		// 仍在 30s 内第 2 次重试 R0：超出 1 次上限，立即吊销整条 Grant。
		f.clock.Advance(5 * time.Second)
		if _, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource); err == nil {
			t.Fatal("second grace retry should be rejected and revoke grant")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r2.AccessToken, f.resource); err == nil {
			t.Fatal("current access token survived grace-limit revocation")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r1.AccessToken, f.resource); err == nil {
			t.Fatal("previous grace access token survived grace-limit revocation")
		}
		if _, err := f.oauth.Refresh(ctx, f.client.ID, r2.RefreshToken, f.resource); err == nil {
			t.Fatal("current refresh token survived grace-limit revocation")
		}
	})
}

func TestOAuthRefreshReplayRevokesOlderHistoryAndExpiredGrace(t *testing.T) {
	t.Run("更早历史代refresh重放立即吊销整条Grant", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		r0 := f.issueInitialTokens(t)

		f.clock.Advance(2 * time.Second)
		r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatal(err)
		}
		f.clock.Advance(2 * time.Second)
		r2, err := f.oauth.Refresh(ctx, f.client.ID, r1.RefreshToken, f.resource)
		if err != nil {
			t.Fatal(err)
		}

		// 即使整体时间不到 30s，R0 已不是紧邻上一代（当前紧邻上一代是 R1），必须立刻按重放吊销。
		f.clock.Advance(2 * time.Second)
		if _, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource); err == nil {
			t.Fatal("older historical refresh token was accepted")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r2.AccessToken, f.resource); err == nil {
			t.Fatal("current access token survived historical replay revocation")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r1.AccessToken, f.resource); err == nil {
			t.Fatal("previous grace access token survived historical replay revocation")
		}
		if _, err := f.oauth.Refresh(ctx, f.client.ID, r2.RefreshToken, f.resource); err == nil {
			t.Fatal("current refresh token survived historical replay revocation")
		}
	})

	t.Run("宽限收敛取代的refresh被重放立即吊销整条Grant", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		r0 := f.issueInitialTokens(t)

		f.clock.Advance(time.Minute)
		r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatal(err)
		}
		f.clock.Advance(5 * time.Second)
		r2, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatal(err)
		}
		// R1 已被 R0 宽限收敛取代并记入 history，再次提交 R1 应立即吊销整条 Grant。
		f.clock.Advance(2 * time.Second)
		if _, err := f.oauth.Refresh(ctx, f.client.ID, r1.RefreshToken, f.resource); err == nil {
			t.Fatal("superseded refresh token R1 was accepted")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r2.AccessToken, f.resource); err == nil {
			t.Fatal("current access token survived superseded token replay")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r1.AccessToken, f.resource); err == nil {
			t.Fatal("previous access token survived superseded token replay")
		}
	})

	t.Run("超过30秒宽限期提交紧邻上一代立即吊销整条Grant", func(t *testing.T) {
		f := newOAuthGraceTestFixture(t)
		ctx := t.Context()
		r0 := f.issueInitialTokens(t)

		f.clock.Advance(time.Minute)
		r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
		if err != nil {
			t.Fatal(err)
		}
		// 刚好到 30s 宽限边界，不再放行宽限，直接吊销 Grant（此时 A0 原本 60s 宽限还没到，也必须立刻失效）。
		f.clock.Advance(oauthPreviousRefreshGraceTTL)
		if _, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource); err == nil {
			t.Fatal("expired grace refresh token was accepted")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r1.AccessToken, f.resource); err == nil {
			t.Fatal("current access token survived expired-grace replay revocation")
		}
		if _, err := f.oauth.AuthenticateAccess(ctx, r0.AccessToken, f.resource); err == nil {
			t.Fatal("previous access token survived expired-grace replay revocation")
		}
	})
}

func TestOAuthRefreshWrongClientOrResourceDoesNotRevokeGrant(t *testing.T) {
	f := newOAuthGraceTestFixture(t)
	ctx := t.Context()
	otherClient, err := f.oauth.RegisterClient(ctx, OAuthClientRegistration{
		Name:          "Other Client",
		RedirectURIs:  []string{"https://other.example/callback"},
		GrantTypes:    []string{"authorization_code", "refresh_token"},
		ResponseTypes: []string{"code"},
	})
	if err != nil {
		t.Fatal(err)
	}

	r0 := f.issueInitialTokens(t)
	f.clock.Advance(time.Minute)
	r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
	if err != nil {
		t.Fatal(err)
	}

	// 错误 client_id 和错误 resource 分别探测当前 refresh、宽限期上一代 refresh，均不得吊销也不得消耗宽限次数。
	f.clock.Advance(5 * time.Second)
	if _, err := f.oauth.Refresh(ctx, otherClient.ID, r1.RefreshToken, f.resource); err == nil {
		t.Fatal("wrong client accepted for current refresh token")
	}
	if _, err := f.oauth.Refresh(ctx, otherClient.ID, r0.RefreshToken, f.resource); err == nil {
		t.Fatal("wrong client accepted for previous refresh token")
	}
	if _, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, "https://nexus.example/other"); err == nil {
		t.Fatal("wrong resource accepted for previous refresh token")
	}
	// 合法客户端的宽限次数仍未被消耗，可以正常完成宽限收敛。
	r2, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
	if err != nil {
		t.Fatalf("wrong client/resource probes should not revoke grant or consume grace uses: %v", err)
	}

	// 再轮换两轮使 R0 成为更早历史代后，错误 client_id 提交 R0 同样不得误吊销。
	f.clock.Advance(time.Minute)
	r3, err := f.oauth.Refresh(ctx, f.client.ID, r2.RefreshToken, f.resource)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.oauth.Refresh(ctx, otherClient.ID, r0.RefreshToken, f.resource); err == nil {
		t.Fatal("wrong client accepted for historical refresh token")
	}
	if _, err := f.oauth.AuthenticateAccess(ctx, r3.AccessToken, f.resource); err != nil {
		t.Fatalf("wrong client historical replay probe revoked valid grant: %v", err)
	}
}

func TestOAuthDiagnosticsLogsSanitizedAndClassifyEvents(t *testing.T) {
	f := newOAuthGraceTestFixture(t)
	ctx := t.Context()
	r0 := f.issueInitialTokens(t)

	// 1. 正常刷新 -> refresh_succeeded
	f.clock.Advance(5 * time.Minute)
	r1, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
	if err != nil {
		t.Fatal(err)
	}
	// 2. 宽限期内使用旧 access -> access_grace_accepted
	f.clock.Advance(10 * time.Second)
	accessInfo, err := f.oauth.AuthenticateAccess(ctx, r0.AccessToken, f.resource)
	if err != nil {
		t.Fatal(err)
	}
	// 3. 错误 client 探测 -> refresh_rejected(client_mismatch)
	_, _ = f.oauth.Refresh(ctx, "wrong-client-id", r0.RefreshToken, f.resource)
	// 4. 宽限期内提交紧邻上一代 refresh -> refresh_grace_accepted
	r2, err := f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
	if err != nil {
		t.Fatal(err)
	}
	// 5. 超出宽限次数再次提交上一代 refresh -> refresh_replay_revoked(grace_limit_exceeded)
	f.clock.Advance(2 * time.Second)
	_, _ = f.oauth.Refresh(ctx, f.client.ID, r0.RefreshToken, f.resource)
	// 6. 吊销后校验 access -> access_rejected(grant_revoked)
	_, _ = f.oauth.AuthenticateAccess(ctx, r2.AccessToken, f.resource)

	rawLogs := f.logs.String()
	// 防泄露硬断言：日志中绝不能出现任何 token 明文、前缀、后缀，或原始 grant/client ID。
	forbiddenSecrets := []string{
		r0.AccessToken, r0.RefreshToken,
		r1.AccessToken, r1.RefreshToken,
		r2.AccessToken, r2.RefreshToken,
		r0.AccessToken[:8], r0.RefreshToken[:8],
		r1.AccessToken[:8], r1.RefreshToken[:8],
		r2.AccessToken[:8], r2.RefreshToken[:8],
		r0.AccessToken[len(r0.AccessToken)-8:], r0.RefreshToken[len(r0.RefreshToken)-8:],
		f.client.ID, accessInfo.GrantID,
	}
	for _, secret := range forbiddenSecrets {
		if strings.Contains(rawLogs, secret) {
			t.Fatalf("OAuth diagnostic logs leaked sensitive value %q:\n%s", secret, rawLogs)
		}
	}

	// 解析结构化 JSON 日志，校验事件枚举、脱敏标识与间隔毫秒数。
	wantGrantRef := redactOAuthID(accessInfo.GrantID)
	wantClientRef := redactOAuthID(f.client.ID)
	seenEvents := map[string]map[string]any{}
	for _, line := range strings.Split(strings.TrimSpace(rawLogs), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("decode log line %q: %v", line, err)
		}
		event, _ := entry["event"].(string)
		reason, _ := entry["reason"].(string)
		key := event
		if reason != "" {
			key = event + ":" + reason
		}
		seenEvents[key] = entry
	}

	for _, required := range []struct {
		key           string
		requireGrant  bool
		requireClient bool
		durationField string
	}{
		{key: "refresh_succeeded", requireGrant: true, requireClient: true, durationField: "elapsed_since_prev_rotation_ms"},
		{key: "access_grace_accepted", requireGrant: true, requireClient: true, durationField: "grace_remaining_ms"},
		{key: "refresh_rejected:client_mismatch", requireGrant: true, requireClient: false},
		{key: "refresh_grace_accepted", requireGrant: true, requireClient: true, durationField: "grace_elapsed_ms"},
		{key: "refresh_replay_revoked:grace_limit_exceeded", requireGrant: true, requireClient: true, durationField: "grace_elapsed_ms"},
		{key: "access_rejected:grant_revoked", requireGrant: true, requireClient: true},
	} {
		entry, ok := seenEvents[required.key]
		if !ok {
			t.Fatalf("missing expected diagnostic log %q in:\n%s", required.key, rawLogs)
		}
		if required.requireGrant && entry["grant_ref"] != wantGrantRef {
			t.Fatalf("event %s grant_ref=%v want=%s", required.key, entry["grant_ref"], wantGrantRef)
		}
		if required.requireClient && entry["client_ref"] != wantClientRef {
			t.Fatalf("event %s client_ref=%v want=%s", required.key, entry["client_ref"], wantClientRef)
		}
		if required.durationField != "" {
			if _, exists := entry[required.durationField]; !exists {
				t.Fatalf("event %s missing duration field %q: %v", required.key, required.durationField, entry)
			}
		}
	}
}

func TestOAuthConcurrentRefreshRaceSafe(t *testing.T) {
	ctx := context.Background()
	// 使用与生产一致的单连接配置，验证多 goroutine 并发刷新与校验下无数据竞争且宽限额度严格受控。
	db, err := core.OpenSQLite(ctx, filepath.Join(t.TempDir(), "oauth-race.db"), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := core.EnsureSchema(ctx, db); err != nil {
		t.Fatal(err)
	}
	webAuth := NewService(db)
	if err := webAuth.InitializeAdmin(ctx, "owner", "correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	loggedIn, err := webAuth.Login(ctx, "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	var logMu sync.Mutex
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(lockedWriter{mu: &logMu, w: &logBuf}, nil))
	oauth := NewOAuthServiceWithLogger(db, logger)
	// 使用每次调用单调递增 1ms 的高精度时钟，确保即使在时钟粒度较粗的平台（如 Windows）上，
	// 若 Refresh 在持有事务锁前采样时间，也会稳定复现并发时序倒置问题。
	baseTime := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	var tick atomic.Int64
	oauth.now = func() time.Time {
		return baseTime.Add(time.Duration(tick.Add(1)) * time.Millisecond)
	}
	resource := "https://nexus.example/mcp"
	client, err := oauth.RegisterClient(ctx, OAuthClientRegistration{
		Name:          "Concurrent Client",
		RedirectURIs:  []string{"https://client.example/callback"},
		GrantTypes:    []string{"authorization_code", "refresh_token"},
		ResponseTypes: []string{"code"},
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier := "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
	digest := sha256.Sum256([]byte(verifier))
	for round := range 8 {
		code, err := oauth.IssueAuthorizationCode(ctx, OAuthAuthorizationInput{
			ClientID:      client.ID,
			UserID:        loggedIn.Session.UserID,
			RedirectURI:   client.RedirectURIs[0],
			CodeChallenge: base64.RawURLEncoding.EncodeToString(digest[:]),
			Resource:      resource,
			Scope:         "mcp",
		})
		if err != nil {
			t.Fatalf("round %d issue code: %v", round, err)
		}
		initial, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], verifier, resource)
		if err != nil {
			t.Fatalf("round %d exchange code: %v", round, err)
		}

		// 两个并发 refresh 使用同一个 R0：1 次正常轮换 + 1 次宽限收敛，两者都应成功且不吊销 Grant。
		start := make(chan struct{})
		var wg sync.WaitGroup
		results := make(chan OAuthIssuedTokens, 2)
		errs := make(chan error, 2)
		for range 2 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				issued, refreshErr := oauth.Refresh(ctx, client.ID, initial.RefreshToken, resource)
				if refreshErr != nil {
					errs <- refreshErr
					return
				}
				results <- issued
			}()
		}
		// 同时并发读取旧 access token，验证 AuthenticateAccess 在并发轮换期间无竞态。
		for range 4 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				_, _ = oauth.AuthenticateAccess(ctx, initial.AccessToken, resource)
			}()
		}
		close(start)
		wg.Wait()
		close(results)
		close(errs)

		for refreshErr := range errs {
			t.Fatalf("round %d concurrent dual refresh should converge within grace without error: %v", round, refreshErr)
		}
		var issuedPairs []OAuthIssuedTokens
		for pair := range results {
			issuedPairs = append(issuedPairs, pair)
		}
		if len(issuedPairs) != 2 {
			t.Fatalf("round %d got %d successful refreshes, want 2", round, len(issuedPairs))
		}
		if issuedPairs[0].RefreshToken == issuedPairs[1].RefreshToken {
			t.Fatalf("round %d concurrent refresh and grace convergence returned identical refresh token", round)
		}
		// 第 3 次再用 R0 刷新时宽限额度已耗尽，必须立即吊销整条 Grant。
		if _, err := oauth.Refresh(ctx, client.ID, initial.RefreshToken, resource); err == nil {
			t.Fatalf("round %d third refresh with R0 after concurrent convergence should revoke grant", round)
		}
		for _, pair := range issuedPairs {
			if _, err := oauth.AuthenticateAccess(ctx, pair.AccessToken, resource); err == nil {
				t.Fatalf("round %d access token remained valid after third refresh revoked grant", round)
			}
		}
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	w  *bytes.Buffer
}

func (l lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}

func TestOAuthAccessLevelLifecycleAndGrantManagement(t *testing.T) {
	service, db, _ := newWebAuthTestService(t)
	ctx := t.Context()
	if err := service.InitializeAdmin(ctx, "owner", "correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	loggedIn, err := service.Login(ctx, "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	oauth := NewOAuthService(db)
	resource := "https://nexus.example/mcp"
	client, err := oauth.RegisterClient(ctx, OAuthClientRegistration{
		Name:          "Readonly Client",
		RedirectURIs:  []string{"https://client.example/callback"},
		GrantTypes:    []string{"authorization_code", "refresh_token"},
		ResponseTypes: []string{"code"},
	})
	if err != nil {
		t.Fatal(err)
	}

	verifier := "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
	digest := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(digest[:])

	code, err := oauth.IssueAuthorizationCode(ctx, OAuthAuthorizationInput{
		ClientID:      client.ID,
		UserID:        loggedIn.Session.UserID,
		RedirectURI:   client.RedirectURIs[0],
		CodeChallenge: challenge,
		Resource:      resource,
		Scope:         "mcp",
		AccessLevel:   MCPAccessReadOnly,
	})
	if err != nil {
		t.Fatal(err)
	}
	issued, err := oauth.ExchangeAuthorizationCode(ctx, client.ID, code, client.RedirectURIs[0], verifier, resource)
	if err != nil {
		t.Fatal(err)
	}
	if issued.AccessLevel != MCPAccessReadOnly {
		t.Fatalf("issued AccessLevel=%q want=%q", issued.AccessLevel, MCPAccessReadOnly)
	}
	access, err := oauth.AuthenticateAccess(ctx, issued.AccessToken, resource)
	if err != nil || access.AccessLevel != MCPAccessReadOnly {
		t.Fatalf("AuthenticateAccess=%+v err=%v", access, err)
	}

	refreshed, err := oauth.Refresh(ctx, client.ID, issued.RefreshToken, resource)
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.AccessLevel != MCPAccessReadOnly {
		t.Fatalf("refreshed AccessLevel=%q want=%q", refreshed.AccessLevel, MCPAccessReadOnly)
	}
	accessAfterRefresh, err := oauth.AuthenticateAccess(ctx, refreshed.AccessToken, resource)
	if err != nil || accessAfterRefresh.AccessLevel != MCPAccessReadOnly {
		t.Fatalf("AuthenticateAccess after refresh=%+v err=%v", accessAfterRefresh, err)
	}

	grants, err := oauth.ListActiveGrants(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(grants) != 1 || grants[0].ID != access.GrantID || grants[0].AccessLevel != MCPAccessReadOnly || grants[0].ClientName != "Readonly Client" {
		t.Fatalf("unexpected active grants: %+v", grants)
	}

	// 在线切换档位为 full 后，不需要客户端重新授权，已签发 token 立即可按 full 鉴权。
	if err := oauth.SetGrantAccessLevel(ctx, access.GrantID, MCPAccessFull); err != nil {
		t.Fatal(err)
	}
	upgraded, err := oauth.AuthenticateAccess(ctx, refreshed.AccessToken, resource)
	if err != nil || upgraded.AccessLevel != MCPAccessFull {
		t.Fatalf("AuthenticateAccess after upgrade=%+v err=%v", upgraded, err)
	}
	refreshedFull, err := oauth.Refresh(ctx, client.ID, refreshed.RefreshToken, resource)
	if err != nil || refreshedFull.AccessLevel != MCPAccessFull {
		t.Fatalf("Refresh after upgrade=%+v err=%v", refreshedFull, err)
	}

	if err := oauth.SetGrantAccessLevel(ctx, "oauthg_missing", MCPAccessReadOnly); !errors.Is(err, ErrOAuthGrantNotFound) {
		t.Fatalf("missing grant error=%v want ErrOAuthGrantNotFound", err)
	}

	if err := oauth.RevokeGrant(ctx, access.GrantID); err != nil {
		t.Fatal(err)
	}
	if _, err := oauth.AuthenticateAccess(ctx, refreshedFull.AccessToken, resource); err == nil {
		t.Fatal("revoked grant access token still succeeded")
	}
	remaining, err := oauth.ListActiveGrants(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining) != 0 {
		t.Fatalf("expected 0 active grants after revoke, got %+v", remaining)
	}
	if err := oauth.RevokeGrant(ctx, "oauthg_missing"); !errors.Is(err, ErrOAuthGrantNotFound) {
		t.Fatalf("revoke missing grant error=%v want ErrOAuthGrantNotFound", err)
	}
}
