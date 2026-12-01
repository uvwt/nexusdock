package httpx

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/uvwt/nexusdock/internal/auth"
)

type mcpGrantResponse struct {
	ID          string `json:"id"`
	ClientID    string `json:"client_id"`
	ClientName  string `json:"client_name"`
	AccessLevel string `json:"access_level"`
	CreatedAt   string `json:"created_at,omitempty"`
	UpdatedAt   string `json:"updated_at,omitempty"`
}

type mcpGrantsResponse struct {
	OK     bool               `json:"ok"`
	Grants []mcpGrantResponse `json:"grants"`
}

type mcpGrantAccessRequest struct {
	AccessLevel string `json:"access_level"`
}

func (s *accessControl) listMCPGrants(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s == nil || s.oauth == nil {
		writeError(w, http.StatusServiceUnavailable, "MCP_GRANTS_UNAVAILABLE", "OAuth 授权存储不可用")
		return
	}
	grants, err := s.oauth.ListActiveGrants(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "MCP_GRANTS_READ_FAILED", "读取 MCP 授权失败")
		return
	}
	response := mcpGrantsResponse{OK: true, Grants: make([]mcpGrantResponse, 0, len(grants))}
	for _, grant := range grants {
		response.Grants = append(response.Grants, mcpGrantResponse{
			ID:          grant.ID,
			ClientID:    grant.ClientID,
			ClientName:  grant.ClientName,
			AccessLevel: grant.AccessLevel,
			CreatedAt:   formatOAuthTime(grant.CreatedAt),
			UpdatedAt:   formatOAuthTime(grant.UpdatedAt),
		})
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *accessControl) updateMCPGrantAccess(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s == nil || s.oauth == nil {
		writeError(w, http.StatusServiceUnavailable, "MCP_GRANTS_UNAVAILABLE", "OAuth 授权存储不可用")
		return
	}
	var request mcpGrantAccessRequest
	if !decodeJSON(w, r, &request) {
		return
	}
	rawLevel := strings.TrimSpace(request.AccessLevel)
	level, ok := auth.NormalizeMCPAccessLevel(rawLevel)
	if !ok || rawLevel == "" {
		writeError(w, http.StatusBadRequest, "MCP_ACCESS_LEVEL_INVALID", "access_level 只能是 full 或 readonly")
		return
	}
	grantID := strings.TrimSpace(chi.URLParam(r, "grantID"))
	if err := s.oauth.SetGrantAccessLevel(r.Context(), grantID, level); err != nil {
		if errors.Is(err, auth.ErrOAuthGrantNotFound) {
			writeError(w, http.StatusNotFound, "MCP_GRANT_NOT_FOUND", "找不到仍有效的 MCP 授权")
			return
		}
		writeError(w, http.StatusInternalServerError, "MCP_GRANTS_UPDATE_FAILED", "更新 MCP 授权档位失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": grantID, "access_level": level})
}

func (s *accessControl) revokeMCPGrant(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s == nil || s.oauth == nil {
		writeError(w, http.StatusServiceUnavailable, "MCP_GRANTS_UNAVAILABLE", "OAuth 授权存储不可用")
		return
	}
	grantID := strings.TrimSpace(chi.URLParam(r, "grantID"))
	if err := s.oauth.RevokeGrant(r.Context(), grantID); err != nil {
		if errors.Is(err, auth.ErrOAuthGrantNotFound) {
			writeError(w, http.StatusNotFound, "MCP_GRANT_NOT_FOUND", "找不到 MCP 授权")
			return
		}
		writeError(w, http.StatusInternalServerError, "MCP_GRANTS_REVOKE_FAILED", "撤销 MCP 授权失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": grantID, "revoked": true})
}

func (s *accessControl) resetMCPReadOnlyToken(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s == nil || s.mcpToken == nil {
		writeError(w, http.StatusServiceUnavailable, "MCP_TOKEN_UNAVAILABLE", "MCP Token 存储不可用")
		return
	}
	token, err := s.mcpToken.ResetReadOnly()
	if err != nil {
		if s.logger != nil {
			s.logger.Error("reset readonly MCP access token failed", "error", err)
		}
		writeError(w, http.StatusInternalServerError, "MCP_TOKEN_RESET_FAILED", "unable to reset readonly MCP access token")
		return
	}
	writeJSON(w, http.StatusOK, mcpAccessTokenResponse{
		OK:            true,
		Token:         token,
		ReadOnlyToken: token,
		AccessLevel:   auth.MCPAccessReadOnly,
	})
}

func formatOAuthTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339Nano)
}

func oauthAccessLevelFromForm(raw string) (string, error) {
	level, ok := auth.NormalizeMCPAccessLevel(raw)
	if !ok {
		return "", errors.New("invalid access_level")
	}
	return level, nil
}
