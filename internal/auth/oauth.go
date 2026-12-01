package auth

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/uvwt/nexusdock/internal/core"
)

const (
	oauthAuthorizationCodeTTL    = 10 * time.Minute
	oauthAccessTokenTTL          = time.Hour
	oauthRefreshTokenTTL         = 90 * 24 * time.Hour
	oauthClientIdleTTL           = 180 * 24 * time.Hour
	oauthClientLimit             = 1000
	oauthPreviousAccessGraceTTL  = 60 * time.Second
	oauthPreviousRefreshGraceTTL = 30 * time.Second
	oauthPreviousRefreshGraceMax = 1
)

var pkceValuePattern = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)

var (
	ErrInvalidOAuthClientMetadata = errors.New("invalid OAuth client metadata")
	ErrOAuthClientLimit           = errors.New("OAuth client registration limit reached")
)

type OAuthService struct {
	db     *sql.DB
	now    func() time.Time
	logger *slog.Logger
}

type OAuthClient struct {
	ID                      string    `json:"client_id"`
	Name                    string    `json:"client_name,omitempty"`
	RedirectURIs            []string  `json:"redirect_uris"`
	GrantTypes              []string  `json:"grant_types"`
	ResponseTypes           []string  `json:"response_types"`
	TokenEndpointAuthMethod string    `json:"token_endpoint_auth_method"`
	CreatedAt               time.Time `json:"-"`
	LastUsedAt              time.Time `json:"-"`
}

type OAuthClientRegistration struct {
	Name                    string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
}

type OAuthAuthorizationInput struct {
	ClientID      string
	UserID        string
	RedirectURI   string
	CodeChallenge string
	Resource      string
	Scope         string
	AccessLevel   string
}

type OAuthIssuedTokens struct {
	AccessToken      string
	RefreshToken     string
	AccessExpiresAt  time.Time
	RefreshExpiresAt time.Time
	Scope            string
	AccessLevel      string
	UserID           string
	ClientID         string
	Resource         string
}

type OAuthAccess struct {
	GrantID     string
	UserID      string
	ClientID    string
	Resource    string
	Scope       string
	AccessLevel string
	ExpiresAt   time.Time
}

type oauthCodeRecord struct {
	ClientID      string
	UserID        string
	RedirectURI   string
	CodeChallenge string
	Resource      string
	Scope         string
	AccessLevel   string
	ExpiresAt     time.Time
}

func NewOAuthService(db *sql.DB) *OAuthService {
	return NewOAuthServiceWithLogger(db, nil)
}

func NewOAuthServiceWithLogger(db *sql.DB, logger *slog.Logger) *OAuthService {
	if db == nil {
		return nil
	}
	return &OAuthService{db: db, now: time.Now, logger: logger}
}

func (s *OAuthService) RegisterClient(ctx context.Context, input OAuthClientRegistration) (OAuthClient, error) {
	if s == nil || s.db == nil {
		return OAuthClient{}, errors.New("OAuth store is unavailable")
	}
	redirects, err := normalizeOAuthRedirectURIs(input.RedirectURIs)
	if err != nil {
		return OAuthClient{}, fmt.Errorf("%w: %v", ErrInvalidOAuthClientMetadata, err)
	}
	grantTypes, err := normalizeOAuthValues(input.GrantTypes, []string{"authorization_code", "refresh_token"}, []string{"authorization_code", "refresh_token"}, "grant_types")
	if err != nil {
		return OAuthClient{}, fmt.Errorf("%w: %v", ErrInvalidOAuthClientMetadata, err)
	}
	if !containsOAuthValue(grantTypes, "authorization_code") {
		return OAuthClient{}, fmt.Errorf("%w: grant_types must include authorization_code", ErrInvalidOAuthClientMetadata)
	}
	responseTypes, err := normalizeOAuthValues(input.ResponseTypes, []string{"code"}, []string{"code"}, "response_types")
	if err != nil {
		return OAuthClient{}, fmt.Errorf("%w: %v", ErrInvalidOAuthClientMetadata, err)
	}
	method := strings.TrimSpace(input.TokenEndpointAuthMethod)
	if method == "" {
		method = "none"
	}
	if method != "none" {
		return OAuthClient{}, fmt.Errorf("%w: token_endpoint_auth_method must be none", ErrInvalidOAuthClientMetadata)
	}
	name := strings.TrimSpace(input.Name)
	if len([]rune(name)) > 120 {
		return OAuthClient{}, fmt.Errorf("%w: client_name is too long", ErrInvalidOAuthClientMetadata)
	}
	clientID, err := core.NewID("oauthc")
	if err != nil {
		return OAuthClient{}, err
	}
	now := s.now().UTC()
	redirectJSON, _ := json.Marshal(redirects)
	grantJSON, _ := json.Marshal(grantTypes)
	responseJSON, _ := json.Marshal(responseTypes)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return OAuthClient{}, fmt.Errorf("begin OAuth client registration: %w", err)
	}
	defer tx.Rollback()

	// 动态注册是公网入口。淘汰长期未使用 client，并顺手清理已过期的一次性状态，
	// 避免攻击者通过合法 DCR/OAuth 请求让 SQLite 永久增长。
	cutoff := now.Add(-oauthClientIdleTTL).Format(time.RFC3339Nano)
	if _, err := tx.ExecContext(ctx, `DELETE FROM oauth_clients WHERE last_used_at < ?`, cutoff); err != nil {
		return OAuthClient{}, fmt.Errorf("prune idle OAuth clients: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM oauth_authorization_codes WHERE expires_at <= ?`, now.Format(time.RFC3339Nano)); err != nil {
		return OAuthClient{}, fmt.Errorf("prune OAuth authorization codes: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM oauth_refresh_token_history WHERE expires_at <= ?`, now.Format(time.RFC3339Nano)); err != nil {
		return OAuthClient{}, fmt.Errorf("prune OAuth refresh history: %w", err)
	}

	result, err := tx.ExecContext(ctx, `INSERT INTO oauth_clients(
		id, client_name, redirect_uris_json, grant_types_json, response_types_json,
		token_endpoint_auth_method, created_at, last_used_at
	) SELECT ?, ?, ?, ?, ?, 'none', ?, ?
	WHERE (SELECT COUNT(*) FROM oauth_clients) < ?`, clientID, name, string(redirectJSON), string(grantJSON), string(responseJSON), now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano), oauthClientLimit)
	if err != nil {
		return OAuthClient{}, fmt.Errorf("register OAuth client: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return OAuthClient{}, fmt.Errorf("read OAuth client registration result: %w", err)
	}
	if changed != 1 {
		return OAuthClient{}, ErrOAuthClientLimit
	}
	if err := tx.Commit(); err != nil {
		return OAuthClient{}, fmt.Errorf("commit OAuth client registration: %w", err)
	}
	return OAuthClient{ID: clientID, Name: name, RedirectURIs: redirects, GrantTypes: grantTypes, ResponseTypes: responseTypes, TokenEndpointAuthMethod: method, CreatedAt: now, LastUsedAt: now}, nil
}

func (s *OAuthService) Client(ctx context.Context, clientID string) (OAuthClient, error) {
	if s == nil || s.db == nil {
		return OAuthClient{}, errors.New("OAuth store is unavailable")
	}
	var client OAuthClient
	var redirectsJSON, grantsJSON, responsesJSON, created, lastUsed string
	err := s.db.QueryRowContext(ctx, `SELECT id, client_name, redirect_uris_json, grant_types_json,
		response_types_json, token_endpoint_auth_method, created_at, last_used_at
		FROM oauth_clients WHERE id = ?`, strings.TrimSpace(clientID)).Scan(
		&client.ID, &client.Name, &redirectsJSON, &grantsJSON, &responsesJSON,
		&client.TokenEndpointAuthMethod, &created, &lastUsed,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return OAuthClient{}, core.NewError(core.CodeNotFound, "OAuth client not found", nil)
	}
	if err != nil {
		return OAuthClient{}, fmt.Errorf("read OAuth client: %w", err)
	}
	if err := json.Unmarshal([]byte(redirectsJSON), &client.RedirectURIs); err != nil {
		return OAuthClient{}, fmt.Errorf("decode OAuth redirects: %w", err)
	}
	if err := json.Unmarshal([]byte(grantsJSON), &client.GrantTypes); err != nil {
		return OAuthClient{}, fmt.Errorf("decode OAuth grants: %w", err)
	}
	if err := json.Unmarshal([]byte(responsesJSON), &client.ResponseTypes); err != nil {
		return OAuthClient{}, fmt.Errorf("decode OAuth responses: %w", err)
	}
	client.CreatedAt, _ = time.Parse(time.RFC3339Nano, created)
	client.LastUsedAt, _ = time.Parse(time.RFC3339Nano, lastUsed)
	return client, nil
}

func (s *OAuthService) ClientAllows(ctx context.Context, clientID, redirectURI string) (OAuthClient, bool) {
	client, err := s.Client(ctx, clientID)
	if err != nil {
		return OAuthClient{}, false
	}
	for _, candidate := range client.RedirectURIs {
		if candidate == redirectURI {
			return client, true
		}
	}
	return client, false
}

func (s *OAuthService) IssueAuthorizationCode(ctx context.Context, input OAuthAuthorizationInput) (string, error) {
	if s == nil || s.db == nil {
		return "", errors.New("OAuth store is unavailable")
	}
	if strings.TrimSpace(input.UserID) == "" || strings.TrimSpace(input.ClientID) == "" || strings.TrimSpace(input.Resource) == "" {
		return "", fmt.Errorf("OAuth authorization identity is incomplete")
	}
	if !ValidPKCEValue(input.CodeChallenge) {
		return "", fmt.Errorf("invalid PKCE code challenge")
	}
	accessLevel, ok := NormalizeMCPAccessLevel(input.AccessLevel)
	if !ok {
		return "", fmt.Errorf("invalid MCP access level")
	}
	if _, ok := s.ClientAllows(ctx, input.ClientID, input.RedirectURI); !ok {
		return "", fmt.Errorf("OAuth redirect is not registered")
	}
	raw, err := randomToken(32)
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	expires := now.Add(oauthAuthorizationCodeTTL)
	_, err = s.db.ExecContext(ctx, `INSERT INTO oauth_authorization_codes(
		code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope, access_level,
		created_at, expires_at
	) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, digestString(raw), input.ClientID, input.UserID,
		input.RedirectURI, input.CodeChallenge, input.Resource, normalizeOAuthScope(input.Scope), accessLevel,
		now.Format(time.RFC3339Nano), expires.Format(time.RFC3339Nano))
	if err != nil {
		return "", fmt.Errorf("store OAuth authorization code: %w", err)
	}
	return raw, nil
}

func (s *OAuthService) ExchangeAuthorizationCode(ctx context.Context, clientID, rawCode, redirectURI, verifier, resource string) (OAuthIssuedTokens, error) {
	if s == nil || s.db == nil {
		return OAuthIssuedTokens{}, errors.New("OAuth store is unavailable")
	}
	if !ValidPKCEValue(verifier) {
		return OAuthIssuedTokens{}, fmt.Errorf("invalid PKCE verifier")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("begin OAuth code exchange: %w", err)
	}
	defer tx.Rollback()
	now := s.now().UTC()
	var record oauthCodeRecord
	var expires string
	var usedAt, grantID sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT client_id, user_id, redirect_uri, code_challenge, resource, scope, access_level, expires_at, used_at, grant_id
		FROM oauth_authorization_codes WHERE code_hash = ?`, digestString(rawCode)).Scan(
		&record.ClientID, &record.UserID, &record.RedirectURI, &record.CodeChallenge, &record.Resource, &record.Scope, &record.AccessLevel, &expires, &usedAt, &grantID,
	)
	if err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("invalid authorization code")
	}
	record.ExpiresAt, err = time.Parse(time.RFC3339Nano, expires)
	if err != nil || !now.Before(record.ExpiresAt) || record.ClientID != clientID || record.RedirectURI != redirectURI || !EquivalentResourceURI(record.Resource, resource) || !verifyPKCE(verifier, record.CodeChallenge) {
		return OAuthIssuedTokens{}, fmt.Errorf("invalid authorization code")
	}
	if usedAt.Valid {
		// RFC 6749 要求拒绝授权码重放，并建议在可关联时吊销基于该授权码签发的 token。
		// 只有完整 PKCE/redirect/resource 校验都通过后才执行吊销，避免仅泄露 code 就能触发拒绝服务。
		if grantID.Valid && grantID.String != "" {
			nowText := now.Format(time.RFC3339Nano)
			if _, revokeErr := tx.ExecContext(ctx, `UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?`, nowText, nowText, grantID.String); revokeErr != nil {
				return OAuthIssuedTokens{}, fmt.Errorf("revoke replayed OAuth authorization grant: %w", revokeErr)
			}
			if commitErr := tx.Commit(); commitErr != nil {
				return OAuthIssuedTokens{}, fmt.Errorf("commit OAuth authorization replay revocation: %w", commitErr)
			}
		}
		return OAuthIssuedTokens{}, fmt.Errorf("invalid authorization code")
	}

	issued, issuedGrantID, err := issueOAuthGrant(ctx, tx, now, record.ClientID, record.UserID, record.Resource, record.Scope, record.AccessLevel)
	if err != nil {
		return OAuthIssuedTokens{}, err
	}
	result, err := tx.ExecContext(ctx, `UPDATE oauth_authorization_codes SET used_at = ?, grant_id = ? WHERE code_hash = ? AND used_at IS NULL`, now.Format(time.RFC3339Nano), issuedGrantID, digestString(rawCode))
	if err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("consume OAuth authorization code: %w", err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		return OAuthIssuedTokens{}, fmt.Errorf("invalid authorization code")
	}
	if _, err := tx.ExecContext(ctx, `UPDATE oauth_clients SET last_used_at = ? WHERE id = ?`, now.Format(time.RFC3339Nano), clientID); err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("touch OAuth client: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("commit OAuth code exchange: %w", err)
	}
	return issued, nil
}

func (s *OAuthService) Refresh(ctx context.Context, clientID, rawRefresh, resource string) (OAuthIssuedTokens, error) {
	if s == nil || s.db == nil {
		return OAuthIssuedTokens{}, errors.New("OAuth store is unavailable")
	}
	rawRefresh = strings.TrimSpace(rawRefresh)
	clientRef := redactOAuthID(clientID)
	if rawRefresh == "" {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "empty_token",
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("begin OAuth refresh: %w", err)
	}
	defer tx.Rollback()
	// 必须在事务持有数据库连接后再采样当前时间：若在 BeginTx 之前取时间，
	// 并发刷新排队等锁时可能拿到早于前一次轮换 previous_refresh_rotated_at 的旧时间戳，
	// 在高精度时钟（如 Linux 纳秒时钟）下会被 now.Before(rotatedAt) 误判为异常并吊销 Grant。
	now := s.now().UTC()
	nowText := now.Format(time.RFC3339Nano)
	refreshHash := digestString(rawRefresh)

	var (
		grantID            string
		storedClientID     string
		userID             string
		storedResource     string
		scope              string
		accessLevel        string
		currentAccessHash  string
		currentAccessExp   string
		currentRefreshHash string
		refreshExpires     string
		prevRefreshHash    sql.NullString
		prevRefreshRotated sql.NullString
		prevRefreshUses    int
		revokedAt          sql.NullString
		userStatus         string
	)
	err = tx.QueryRowContext(ctx, `SELECT g.id, g.client_id, g.user_id, g.resource, g.scope, g.access_level,
		g.access_token_hash, g.access_expires_at, g.refresh_token_hash, g.refresh_expires_at,
		g.previous_refresh_token_hash, g.previous_refresh_rotated_at, g.previous_refresh_grace_uses,
		g.revoked_at, u.status
		FROM oauth_grants g JOIN users u ON u.id = g.user_id
		WHERE g.refresh_token_hash = ? OR g.previous_refresh_token_hash = ?`, refreshHash, refreshHash).Scan(
		&grantID, &storedClientID, &userID, &storedResource, &scope, &accessLevel,
		&currentAccessHash, &currentAccessExp, &currentRefreshHash, &refreshExpires,
		&prevRefreshHash, &prevRefreshRotated, &prevRefreshUses,
		&revokedAt, &userStatus,
	)
	if errors.Is(err, sql.ErrNoRows) {
		// 未命中当前或紧邻上一代 refresh token，则检查是否属于更早的历史代。
		// 只有 client/resource 都匹配时才按重放吊销整条 Grant，避免错误 client_id 触发拒绝服务。
		var (
			replayGrantID   string
			replayClientID  string
			replayResource  string
			replayRevokedAt sql.NullString
			replayRotatedAt sql.NullString
			replayGraceUses int
		)
		replayErr := tx.QueryRowContext(ctx, `SELECT h.grant_id, g.client_id, g.resource, g.revoked_at,
			g.previous_refresh_rotated_at, g.previous_refresh_grace_uses
			FROM oauth_refresh_token_history h
			JOIN oauth_grants g ON g.id = h.grant_id
			WHERE h.token_hash = ? AND h.expires_at > ?`, refreshHash, nowText).Scan(
			&replayGrantID, &replayClientID, &replayResource, &replayRevokedAt, &replayRotatedAt, &replayGraceUses,
		)
		if errors.Is(replayErr, sql.ErrNoRows) {
			s.log().Warn("OAuth refresh rejected",
				"event", "refresh_rejected",
				"reason", "token_not_found",
				"client_ref", clientRef,
			)
			return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
		}
		if replayErr != nil {
			return OAuthIssuedTokens{}, fmt.Errorf("read OAuth refresh history: %w", replayErr)
		}
		replayGrantRef := redactOAuthID(replayGrantID)
		if replayClientID != clientID || !EquivalentResourceURI(replayResource, resource) {
			s.log().Warn("OAuth refresh rejected",
				"event", "refresh_rejected",
				"reason", "client_or_resource_mismatch",
				"grant_ref", replayGrantRef,
				"client_ref", clientRef,
			)
			return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
		}
		if replayRevokedAt.Valid {
			s.log().Warn("OAuth refresh rejected",
				"event", "refresh_rejected",
				"reason", "grant_revoked",
				"grant_ref", replayGrantRef,
				"client_ref", clientRef,
			)
			return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
		}
		if err := revokeOAuthGrantInTx(ctx, tx, nowText, replayGrantID); err != nil {
			return OAuthIssuedTokens{}, err
		}
		s.log().Warn("OAuth refresh replay revoked grant",
			"event", "refresh_replay_revoked",
			"reason", "historical_token_replay",
			"grant_ref", replayGrantRef,
			"client_ref", clientRef,
			"grace_elapsed_ms", elapsedMillisSince(now, replayRotatedAt),
			"grace_uses", replayGraceUses,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	if err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("read OAuth refresh grant: %w", err)
	}

	grantRef := redactOAuthID(grantID)
	// 先校验 client_id 与 resource，确保错误客户端或跨资源请求永远不会触发吊销或消耗宽限次数。
	if storedClientID != clientID {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "client_mismatch",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	if !EquivalentResourceURI(storedResource, resource) {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "resource_mismatch",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	if revokedAt.Valid {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "grant_revoked",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	if userStatus != "active" {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "user_inactive",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	refreshExpiry, err := time.Parse(time.RFC3339Nano, refreshExpires)
	if err != nil || !now.Before(refreshExpiry) {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "refresh_expired",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}

	matchedPrevious := currentRefreshHash != refreshHash && prevRefreshHash.Valid && prevRefreshHash.String == refreshHash
	if matchedPrevious {
		// 紧邻上一代 refresh token 仅允许在短宽限窗口（30s）内收敛一次，防止断包重试或并发刷新误吊销。
		// 超过宽限次数或超过宽限时间窗口时，仍严格按重放攻击吊销整条 Grant。
		rotatedAt, parseErr := time.Parse(time.RFC3339Nano, prevRefreshRotated.String)
		graceElapsedMs := elapsedMillisSince(now, prevRefreshRotated)
		if prevRefreshUses >= oauthPreviousRefreshGraceMax {
			if err := revokeOAuthGrantInTx(ctx, tx, nowText, grantID); err != nil {
				return OAuthIssuedTokens{}, err
			}
			s.log().Warn("OAuth refresh replay revoked grant",
				"event", "refresh_replay_revoked",
				"reason", "grace_limit_exceeded",
				"grant_ref", grantRef,
				"client_ref", clientRef,
				"grace_elapsed_ms", graceElapsedMs,
				"grace_uses", prevRefreshUses,
			)
			return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
		}
		if !prevRefreshRotated.Valid || parseErr != nil || now.Before(rotatedAt) || !now.Before(rotatedAt.Add(oauthPreviousRefreshGraceTTL)) {
			if err := revokeOAuthGrantInTx(ctx, tx, nowText, grantID); err != nil {
				return OAuthIssuedTokens{}, err
			}
			s.log().Warn("OAuth refresh replay revoked grant",
				"event", "refresh_replay_revoked",
				"reason", "grace_window_expired",
				"grant_ref", grantRef,
				"client_ref", clientRef,
				"grace_elapsed_ms", graceElapsedMs,
				"grace_uses", prevRefreshUses,
			)
			return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
		}

		access, err := randomToken(32)
		if err != nil {
			return OAuthIssuedTokens{}, err
		}
		refresh, err := randomToken(32)
		if err != nil {
			return OAuthIssuedTokens{}, err
		}
		accessExpiry := now.Add(oauthAccessTokenTTL)
		prevAccessHash, prevAccessGraceUntil := computePreviousAccessGrace(now, currentAccessHash, currentAccessExp)
		// 宽限收敛会签发新一对 token；将被取代的当前 refresh token 写入历史表，防止其后续被重放，
		// 同时保持 previous_refresh_token_hash 与 previous_refresh_rotated_at 不变且消耗宽限次数，绝不延长 30s 窗口。
		if _, err := tx.ExecContext(ctx, `INSERT INTO oauth_refresh_token_history(token_hash, grant_id, expires_at) VALUES(?, ?, ?)`,
			currentRefreshHash, grantID, refreshExpiry.Format(time.RFC3339Nano)); err != nil {
			return OAuthIssuedTokens{}, fmt.Errorf("remember superseded OAuth refresh token: %w", err)
		}
		result, err := tx.ExecContext(ctx, `UPDATE oauth_grants
			SET access_token_hash = ?, refresh_token_hash = ?, access_expires_at = ?,
			    previous_access_token_hash = ?, previous_access_grace_until = ?,
			    previous_refresh_grace_uses = previous_refresh_grace_uses + 1, updated_at = ?
			WHERE id = ? AND refresh_token_hash = ? AND previous_refresh_token_hash = ? AND previous_refresh_grace_uses = ? AND revoked_at IS NULL`,
			digestString(access), digestString(refresh), accessExpiry.Format(time.RFC3339Nano),
			prevAccessHash, prevAccessGraceUntil, nowText,
			grantID, currentRefreshHash, refreshHash, prevRefreshUses,
		)
		if err != nil {
			return OAuthIssuedTokens{}, fmt.Errorf("converge OAuth refresh token within grace window: %w", err)
		}
		changed, _ := result.RowsAffected()
		if changed != 1 {
			s.log().Warn("OAuth refresh rejected",
				"event", "refresh_rejected",
				"reason", "concurrent_conflict",
				"grant_ref", grantRef,
				"client_ref", clientRef,
				"grace_elapsed_ms", graceElapsedMs,
			)
			return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
		}
		if _, err := tx.ExecContext(ctx, `UPDATE oauth_clients SET last_used_at = ? WHERE id = ?`, nowText, clientID); err != nil {
			return OAuthIssuedTokens{}, fmt.Errorf("touch OAuth client: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return OAuthIssuedTokens{}, fmt.Errorf("commit OAuth grace refresh: %w", err)
		}
		s.log().Info("OAuth previous refresh token converged within grace window",
			"event", "refresh_grace_accepted",
			"grant_ref", grantRef,
			"client_ref", clientRef,
			"grace_elapsed_ms", graceElapsedMs,
			"grace_uses", prevRefreshUses+1,
		)
		return OAuthIssuedTokens{AccessToken: access, RefreshToken: refresh, AccessExpiresAt: accessExpiry, RefreshExpiresAt: refreshExpiry, Scope: scope, AccessLevel: accessLevel, UserID: userID, ClientID: clientID, Resource: storedResource}, nil
	}

	access, err := randomToken(32)
	if err != nil {
		return OAuthIssuedTokens{}, err
	}
	refresh, err := randomToken(32)
	if err != nil {
		return OAuthIssuedTokens{}, err
	}
	accessExpiry := now.Add(oauthAccessTokenTTL)
	prevAccessHash, prevAccessGraceUntil := computePreviousAccessGrace(now, currentAccessHash, currentAccessExp)
	if _, err := tx.ExecContext(ctx, `INSERT INTO oauth_refresh_token_history(token_hash, grant_id, expires_at) VALUES(?, ?, ?)`, refreshHash, grantID, refreshExpiry.Format(time.RFC3339Nano)); err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("remember rotated OAuth refresh token: %w", err)
	}
	result, err := tx.ExecContext(ctx, `UPDATE oauth_grants
		SET access_token_hash = ?, refresh_token_hash = ?, access_expires_at = ?,
		    previous_access_token_hash = ?, previous_access_grace_until = ?,
		    previous_refresh_token_hash = ?, previous_refresh_rotated_at = ?, previous_refresh_grace_uses = 0,
		    updated_at = ?
		WHERE id = ? AND refresh_token_hash = ? AND revoked_at IS NULL`,
		digestString(access), digestString(refresh), accessExpiry.Format(time.RFC3339Nano),
		prevAccessHash, prevAccessGraceUntil,
		refreshHash, nowText,
		nowText, grantID, refreshHash,
	)
	if err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("rotate OAuth refresh token: %w", err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		s.log().Warn("OAuth refresh rejected",
			"event", "refresh_rejected",
			"reason", "concurrent_conflict",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthIssuedTokens{}, fmt.Errorf("invalid refresh token")
	}
	if _, err := tx.ExecContext(ctx, `UPDATE oauth_clients SET last_used_at = ? WHERE id = ?`, nowText, clientID); err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("touch OAuth client: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return OAuthIssuedTokens{}, fmt.Errorf("commit OAuth refresh: %w", err)
	}
	s.log().Info("OAuth refresh succeeded",
		"event", "refresh_succeeded",
		"grant_ref", grantRef,
		"client_ref", clientRef,
		"elapsed_since_prev_rotation_ms", elapsedMillisSince(now, prevRefreshRotated),
	)
	return OAuthIssuedTokens{AccessToken: access, RefreshToken: refresh, AccessExpiresAt: accessExpiry, RefreshExpiresAt: refreshExpiry, Scope: scope, AccessLevel: accessLevel, UserID: userID, ClientID: clientID, Resource: storedResource}, nil
}

func (s *OAuthService) AuthenticateAccess(ctx context.Context, raw, resource string) (OAuthAccess, error) {
	if s == nil || s.db == nil {
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "empty_token",
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	tokenHash := digestString(raw)
	var (
		access         OAuthAccess
		currentHash    string
		expires        string
		prevHash       sql.NullString
		prevGraceUntil sql.NullString
		revokedAt      sql.NullString
		userStatus     string
	)
	err := s.db.QueryRowContext(ctx, `SELECT g.id, g.user_id, g.client_id, g.resource, g.scope, g.access_level,
		g.access_token_hash, g.access_expires_at, g.previous_access_token_hash, g.previous_access_grace_until,
		g.revoked_at, u.status
		FROM oauth_grants g JOIN users u ON u.id = g.user_id
		WHERE g.access_token_hash = ? OR g.previous_access_token_hash = ?`, tokenHash, tokenHash).Scan(
		&access.GrantID, &access.UserID, &access.ClientID, &access.Resource, &access.Scope, &access.AccessLevel,
		&currentHash, &expires, &prevHash, &prevGraceUntil,
		&revokedAt, &userStatus,
	)
	if errors.Is(err, sql.ErrNoRows) {
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "token_not_found",
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	if err != nil {
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	now := s.now().UTC()
	grantRef := redactOAuthID(access.GrantID)
	clientRef := redactOAuthID(access.ClientID)
	// Grant 一旦被撤销或因重放吊销，当前与宽限期 access token 必须全部立即失效。
	if revokedAt.Valid {
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "grant_revoked",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	if userStatus != "active" {
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "user_inactive",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	if !EquivalentResourceURI(access.Resource, resource) {
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "resource_mismatch",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	if currentHash == tokenHash {
		access.ExpiresAt, err = time.Parse(time.RFC3339Nano, expires)
		if err != nil || !now.Before(access.ExpiresAt) {
			overdueMs := int64(-1)
			if err == nil {
				overdueMs = max(int64(0), now.Sub(access.ExpiresAt).Milliseconds())
			}
			s.log().Warn("OAuth access token rejected",
				"event", "access_rejected",
				"reason", "access_expired",
				"grant_ref", grantRef,
				"client_ref", clientRef,
				"overdue_ms", overdueMs,
			)
			return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
		}
		return access, nil
	}

	// 命中紧邻上一代 access token：仅在 previous_access_grace_until 之前放行，
	// 防止高频刷新瞬间在途的 /mcp 请求误吃 401。
	if !prevHash.Valid || prevHash.String != tokenHash || !prevGraceUntil.Valid {
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "access_grace_expired",
			"grant_ref", grantRef,
			"client_ref", clientRef,
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	graceUntil, parseErr := time.Parse(time.RFC3339Nano, prevGraceUntil.String)
	if parseErr != nil || !now.Before(graceUntil) {
		overdueMs := int64(-1)
		if parseErr == nil {
			overdueMs = max(int64(0), now.Sub(graceUntil).Milliseconds())
		}
		s.log().Warn("OAuth access token rejected",
			"event", "access_rejected",
			"reason", "access_grace_expired",
			"grant_ref", grantRef,
			"client_ref", clientRef,
			"overdue_ms", overdueMs,
		)
		return OAuthAccess{}, fmt.Errorf("invalid OAuth access token")
	}
	access.ExpiresAt = graceUntil
	s.log().Info("OAuth previous access token accepted within grace window",
		"event", "access_grace_accepted",
		"grant_ref", grantRef,
		"client_ref", clientRef,
		"grace_remaining_ms", graceUntil.Sub(now).Milliseconds(),
	)
	return access, nil
}

func (s *OAuthService) log() *slog.Logger {
	if s != nil && s.logger != nil {
		return s.logger
	}
	return slog.Default()
}

// computePreviousAccessGrace 计算上一代 access token 的宽限截止时间，
// 严格取 min(now + 60s, oldAccessExpiresAt)，确保宽限期绝不延长旧 token 的原始 TTL。
func computePreviousAccessGrace(now time.Time, accessHash, accessExpiresText string) (sql.NullString, sql.NullString) {
	if strings.TrimSpace(accessHash) == "" {
		return sql.NullString{}, sql.NullString{}
	}
	oldExpiry, err := time.Parse(time.RFC3339Nano, accessExpiresText)
	if err != nil || !now.Before(oldExpiry) {
		return sql.NullString{}, sql.NullString{}
	}
	graceUntil := now.Add(oauthPreviousAccessGraceTTL)
	if oldExpiry.Before(graceUntil) {
		graceUntil = oldExpiry
	}
	return sql.NullString{String: accessHash, Valid: true},
		sql.NullString{String: graceUntil.Format(time.RFC3339Nano), Valid: true}
}

func revokeOAuthGrantInTx(ctx context.Context, tx *sql.Tx, nowText, grantID string) error {
	if _, err := tx.ExecContext(ctx, `UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?`, nowText, nowText, grantID); err != nil {
		return fmt.Errorf("revoke replayed OAuth grant: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit OAuth replay revocation: %w", err)
	}
	return nil
}

// redactOAuthID 使用截断 SHA-256 摘要脱敏 grant_id / client_id，
// 既能在排查日志中关联同一授权链路，又不暴露原始标识或令牌内容。
func redactOAuthID(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:6])
}

func elapsedMillisSince(now time.Time, raw sql.NullString) int64 {
	if !raw.Valid {
		return -1
	}
	parsed, err := time.Parse(time.RFC3339Nano, raw.String)
	if err != nil {
		return -1
	}
	elapsed := now.Sub(parsed).Milliseconds()
	if elapsed < 0 {
		return 0
	}
	return elapsed
}

func (s *OAuthService) RevokeUserGrants(ctx context.Context, userID string) error {
	if s == nil || s.db == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.ExecContext(ctx, `UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE user_id = ?`, now, now, userID)
	if err != nil {
		return fmt.Errorf("revoke OAuth grants: %w", err)
	}
	return nil
}

// ErrOAuthGrantNotFound 表示目标 OAuth 授权不存在或已失效。
var ErrOAuthGrantNotFound = errors.New("OAuth grant not found")

// OAuthGrantView 是控制台展示的一条 MCP 客户端授权，不含任何 token 明文或哈希。
type OAuthGrantView struct {
	ID          string
	ClientID    string
	ClientName  string
	AccessLevel string
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

func (s *OAuthService) ListActiveGrants(ctx context.Context) ([]OAuthGrantView, error) {
	if s == nil || s.db == nil {
		return nil, errors.New("OAuth store is unavailable")
	}
	now := s.now().UTC()
	rows, err := s.db.QueryContext(ctx, `SELECT g.id, g.client_id, c.client_name, g.access_level, g.refresh_expires_at, g.created_at, g.updated_at
		FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
		WHERE g.revoked_at IS NULL
		ORDER BY g.updated_at DESC, g.id`)
	if err != nil {
		return nil, fmt.Errorf("list OAuth grants: %w", err)
	}
	defer rows.Close()
	grants := []OAuthGrantView{}
	for rows.Next() {
		var grant OAuthGrantView
		var refreshExpires, created, updated string
		if err := rows.Scan(&grant.ID, &grant.ClientID, &grant.ClientName, &grant.AccessLevel, &refreshExpires, &created, &updated); err != nil {
			return nil, fmt.Errorf("scan OAuth grant: %w", err)
		}
		if expiry, err := time.Parse(time.RFC3339Nano, refreshExpires); err == nil && now.After(expiry) {
			continue
		}
		grant.CreatedAt, _ = time.Parse(time.RFC3339Nano, created)
		grant.UpdatedAt, _ = time.Parse(time.RFC3339Nano, updated)
		if normalized, ok := NormalizeMCPAccessLevel(grant.AccessLevel); ok {
			grant.AccessLevel = normalized
		} else {
			grant.AccessLevel = MCPAccessFull
		}
		grants = append(grants, grant)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list OAuth grants: %w", err)
	}
	return grants, nil
}

// SetGrantAccessLevel 立刻改写仍有效授权的档位。后续 tools/list 与 tools/call 按库里的当前值判断，不要求客户端重新授权。
func (s *OAuthService) SetGrantAccessLevel(ctx context.Context, grantID, accessLevel string) error {
	if s == nil || s.db == nil {
		return errors.New("OAuth store is unavailable")
	}
	normalized, ok := NormalizeMCPAccessLevel(accessLevel)
	if !ok || strings.TrimSpace(accessLevel) == "" {
		return fmt.Errorf("invalid MCP access level")
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	result, err := s.db.ExecContext(ctx, `UPDATE oauth_grants SET access_level = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL`, normalized, now, strings.TrimSpace(grantID))
	if err != nil {
		return fmt.Errorf("update OAuth grant access level: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check updated OAuth grant rows: %w", err)
	}
	if changed != 1 {
		return ErrOAuthGrantNotFound
	}
	return nil
}

func (s *OAuthService) RevokeGrant(ctx context.Context, grantID string) error {
	if s == nil || s.db == nil {
		return errors.New("OAuth store is unavailable")
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	result, err := s.db.ExecContext(ctx, `UPDATE oauth_grants SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?`, now, now, strings.TrimSpace(grantID))
	if err != nil {
		return fmt.Errorf("revoke OAuth grant: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check revoked OAuth grant rows: %w", err)
	}
	if changed != 1 {
		return ErrOAuthGrantNotFound
	}
	return nil
}

func issueOAuthGrant(ctx context.Context, tx *sql.Tx, now time.Time, clientID, userID, resource, scope, accessLevel string) (OAuthIssuedTokens, string, error) {
	normalizedLevel, ok := NormalizeMCPAccessLevel(accessLevel)
	if !ok {
		return OAuthIssuedTokens{}, "", fmt.Errorf("invalid MCP access level")
	}
	access, err := randomToken(32)
	if err != nil {
		return OAuthIssuedTokens{}, "", err
	}
	refresh, err := randomToken(32)
	if err != nil {
		return OAuthIssuedTokens{}, "", err
	}
	grantID, err := core.NewID("oauthg")
	if err != nil {
		return OAuthIssuedTokens{}, "", err
	}
	accessExpiry := now.Add(oauthAccessTokenTTL)
	refreshExpiry := now.Add(oauthRefreshTokenTTL)
	_, err = tx.ExecContext(ctx, `INSERT INTO oauth_grants(
		id, client_id, user_id, resource, scope, access_level, access_token_hash, refresh_token_hash,
		access_expires_at, refresh_expires_at, created_at, updated_at
	) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, grantID, clientID, userID, resource, normalizeOAuthScope(scope), normalizedLevel,
		digestString(access), digestString(refresh), accessExpiry.Format(time.RFC3339Nano), refreshExpiry.Format(time.RFC3339Nano),
		now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return OAuthIssuedTokens{}, "", fmt.Errorf("create OAuth grant: %w", err)
	}
	return OAuthIssuedTokens{AccessToken: access, RefreshToken: refresh, AccessExpiresAt: accessExpiry, RefreshExpiresAt: refreshExpiry, Scope: normalizeOAuthScope(scope), AccessLevel: normalizedLevel, UserID: userID, ClientID: clientID, Resource: resource}, grantID, nil
}

func ValidPKCEValue(value string) bool { return pkceValuePattern.MatchString(value) }

func verifyPKCE(verifier, challenge string) bool {
	digest := sha256.Sum256([]byte(verifier))
	got := base64.RawURLEncoding.EncodeToString(digest[:])
	return len(got) == len(challenge) && subtle.ConstantTimeCompare([]byte(got), []byte(challenge)) == 1
}

func EquivalentResourceURI(left, right string) bool {
	leftCanonical, leftOK := canonicalOAuthResourceURI(left)
	rightCanonical, rightOK := canonicalOAuthResourceURI(right)
	return leftOK && rightOK && leftCanonical == rightCanonical
}

func canonicalOAuthResourceURI(raw string) (string, bool) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return "", false
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", false
	}
	hostname := strings.ToLower(parsed.Hostname())
	port := parsed.Port()
	if (parsed.Scheme == "https" && port == "443") || (parsed.Scheme == "http" && port == "80") {
		port = ""
	}
	if strings.Contains(hostname, ":") {
		hostname = "[" + hostname + "]"
	}
	parsed.Host = hostname
	if port != "" {
		parsed.Host += ":" + port
	}
	return parsed.String(), true
}

func ValidOAuthRedirectURI(raw string) bool {
	raw = strings.TrimSpace(raw)
	switch raw {
	case "grokbot://mcp/oauth/callback", "cursor://anysphere.cursor-mcp/oauth/callback":
		// 桌面客户端的私有 scheme 无法像 HTTPS 一样按 origin 校验，因此只允许已知客户端的完整固定回调。
		return true
	}

	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" || parsed.Opaque != "" {
		return false
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		return true
	case "http":
		host := strings.ToLower(parsed.Hostname())
		if host == "localhost" {
			return true
		}
		ip := net.ParseIP(host)
		return ip != nil && ip.IsLoopback()
	default:
		return false
	}
}

func normalizeOAuthRedirectURIs(values []string) ([]string, error) {
	if len(values) == 0 || len(values) > 16 {
		return nil, fmt.Errorf("redirect_uris must contain 1 to 16 entries")
	}
	seen := make(map[string]struct{}, len(values))
	clean := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if !ValidOAuthRedirectURI(value) {
			return nil, fmt.Errorf("invalid redirect_uri")
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		clean = append(clean, value)
	}
	return clean, nil
}

func normalizeOAuthValues(values, supported, defaults []string, label string) ([]string, error) {
	if len(values) == 0 {
		return append([]string(nil), defaults...), nil
	}
	allowed := make(map[string]struct{}, len(supported))
	for _, value := range supported {
		allowed[value] = struct{}{}
	}
	seen := map[string]struct{}{}
	clean := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if _, ok := allowed[value]; !ok {
			return nil, fmt.Errorf("unsupported %s value", label)
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		clean = append(clean, value)
	}
	sort.Strings(clean)
	return clean, nil
}

func normalizeOAuthScope(scope string) string {
	if strings.TrimSpace(scope) == "" {
		return "mcp"
	}
	return strings.Join(strings.Fields(scope), " ")
}

func containsOAuthValue(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
