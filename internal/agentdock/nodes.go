package agentdock

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"mime"
	"net/url"
	"strings"
	"sync"
	"time"

	protocol "github.com/uvwt/agentdock-protocol"
	"github.com/uvwt/nexusdock/internal/core"
)

const (
	pairingCodeTTL                 = 10 * time.Minute
	pairingCodeMaxGenerateAttempts = 16
	pairingCodeHMACKeyFile         = "pairing-code-hmac.key"
)

var (
	ErrNodeNotFound       = errors.New("AgentDock 节点不存在")
	ErrNodeExists         = errors.New("AgentDock 设备已经配对")
	ErrNodeDisabled       = errors.New("AgentDock 节点已停用")
	ErrPairingCodeInvalid = errors.New("AgentDock 配对码无效或已过期")
)

type ValidationError struct{ Message string }

func (e ValidationError) Error() string { return e.Message }

func invalid(message string) error { return ValidationError{Message: message} }

type Node struct {
	ID                 string     `json:"id"`
	DeviceID           string     `json:"device_id"`
	Name               string     `json:"name"`
	Enabled            bool       `json:"enabled"`
	Version            string     `json:"version,omitempty"`
	ProtocolVersion    string     `json:"protocol_version,omitempty"`
	OS                 string     `json:"os,omitempty"`
	Arch               string     `json:"arch,omitempty"`
	Capabilities       []string   `json:"capabilities"`
	BridgeCapabilities []string   `json:"bridge_capabilities"`
	ToolContractHash   string     `json:"tool_contract_hash,omitempty"`
	Online             bool       `json:"online"`
	LastSeenAt         *time.Time `json:"last_seen_at,omitempty"`
	CreatedAt          time.Time  `json:"created_at"`
	UpdatedAt          time.Time  `json:"updated_at"`
}

type PairingCode struct {
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expires_at"`
}

// PairInput 与 protocol.PairRequest 保持同一字段形状。HTTP 边界通过显式类型转换进入核心层，
// 协议字段发生变化时会在编译期暴露，而不是让两份 JSON 契约静默漂移。
type PairInput struct {
	Code     string `json:"code"`
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
}

type UpdateInput struct {
	Name    *string `json:"name,omitempty"`
	Enabled *bool   `json:"enabled,omitempty"`
}

type Store struct {
	db         *sql.DB
	dataDir    string
	now        func() time.Time
	secretMu   sync.Mutex
	pairingKey []byte
}

func NewStore(db *sql.DB, dataDir string) (*Store, error) {
	if db == nil {
		return nil, errors.New("AgentDock 节点数据库不能为空")
	}
	return &Store{db: db, dataDir: strings.TrimSpace(dataDir), now: time.Now}, nil
}

func (s *Store) List(ctx context.Context) ([]Node, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT d.id, d.device_id, d.name, d.enabled, d.version, d.protocol_version,
		d.os, d.arch, d.capabilities_json, COALESCE(bc.capabilities_json, '[]'), d.tool_contract_hash, d.last_seen_at, d.created_at, d.updated_at
		FROM agentdock_devices d
		LEFT JOIN agentdock_bridge_capabilities bc ON bc.node_id = d.id
		ORDER BY d.name COLLATE NOCASE, d.id`)
	if err != nil {
		return nil, fmt.Errorf("列出 AgentDock 节点: %w", err)
	}
	defer rows.Close()

	nodes := make([]Node, 0)
	for rows.Next() {
		node, err := scanNode(rows)
		if err != nil {
			return nil, err
		}
		nodes = append(nodes, node)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历 AgentDock 节点: %w", err)
	}
	return nodes, nil
}

func (s *Store) Get(ctx context.Context, id string) (Node, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return Node{}, invalid("节点 ID 不能为空")
	}
	row := s.db.QueryRowContext(ctx, `SELECT d.id, d.device_id, d.name, d.enabled, d.version, d.protocol_version,
		d.os, d.arch, d.capabilities_json, COALESCE(bc.capabilities_json, '[]'), d.tool_contract_hash, d.last_seen_at, d.created_at, d.updated_at
		FROM agentdock_devices d
		LEFT JOIN agentdock_bridge_capabilities bc ON bc.node_id = d.id
		WHERE d.id = ?`, id)
	node, err := scanNode(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Node{}, ErrNodeNotFound
	}
	return node, err
}

func (s *Store) CreatePairingCode(ctx context.Context) (PairingCode, error) {
	now := s.now().UTC()
	expiresAt := now.Add(pairingCodeTTL)
	nowFormatted := now.Format(time.RFC3339Nano)
	expiresFormatted := expiresAt.Format(time.RFC3339Nano)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PairingCode{}, fmt.Errorf("开始创建 AgentDock 配对码事务: %w", err)
	}
	defer tx.Rollback()

	// 自托管单实例同一时刻只需保留当前有效配对码：生成新码时直接作废未消费旧码并清理已过期记录，
	// 避免历史短码堆积扩大猜测面；未过期的已消费记录继续保留至过期，防止刚用过的短码立刻被复用。
	if _, err := tx.ExecContext(ctx, `DELETE FROM agentdock_pairing_codes WHERE used_at IS NULL OR expires_at <= ?`, nowFormatted); err != nil {
		return PairingCode{}, fmt.Errorf("清理旧 AgentDock 配对码: %w", err)
	}

	var code string
	for range pairingCodeMaxGenerateAttempts {
		candidate, err := randomPairingCode()
		if err != nil {
			return PairingCode{}, err
		}
		codeHash, err := s.pairingCodeHash(candidate)
		if err != nil {
			return PairingCode{}, err
		}
		id, err := core.NewID("pair")
		if err != nil {
			return PairingCode{}, err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO agentdock_pairing_codes(id, code_hash, expires_at, created_at)
			VALUES(?, ?, ?, ?)`, id, codeHash, expiresFormatted, nowFormatted)
		if err != nil {
			if core.IsSQLiteConflict(err) || strings.Contains(strings.ToLower(err.Error()), "unique") {
				continue
			}
			return PairingCode{}, fmt.Errorf("保存 AgentDock 配对码: %w", err)
		}
		code = candidate
		break
	}
	if code == "" {
		return PairingCode{}, errors.New("生成唯一 AgentDock 配对码失败")
	}
	if err := tx.Commit(); err != nil {
		return PairingCode{}, fmt.Errorf("提交 AgentDock 配对码事务: %w", err)
	}
	return PairingCode{Code: code, ExpiresAt: expiresAt}, nil
}

func (s *Store) Pair(ctx context.Context, input PairInput) (Node, error) {
	rawCode := strings.TrimSpace(input.Code)
	deviceID := strings.TrimSpace(input.DeviceID)
	name := strings.TrimSpace(input.Name)
	if rawCode == "" {
		return Node{}, invalid("配对码不能为空")
	}
	if !protocol.ValidDeviceID(deviceID) {
		return Node{}, invalid("设备 ID 格式无效")
	}
	if !protocol.ValidNodeName(name) {
		return Node{}, invalid("节点名称必须为 1 到 100 个字符")
	}
	code, ok := normalizePairingCode(rawCode)
	if !ok {
		return Node{}, ErrPairingCodeInvalid
	}
	codeHash, err := s.pairingCodeHash(code)
	if err != nil {
		return Node{}, err
	}

	nodeID, err := core.NewID("node")
	if err != nil {
		return Node{}, err
	}
	now := s.now().UTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Node{}, fmt.Errorf("开始 AgentDock 配对事务: %w", err)
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(ctx, `UPDATE agentdock_pairing_codes SET used_at = ?
		WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`,
		now.Format(time.RFC3339Nano), codeHash, now.Format(time.RFC3339Nano))
	if err != nil {
		return Node{}, fmt.Errorf("消费 AgentDock 配对码: %w", err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		return Node{}, ErrPairingCodeInvalid
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO agentdock_devices(
		id, device_id, name, enabled, created_at, updated_at
	) VALUES(?, ?, ?, 1, ?, ?)`, nodeID, deviceID, name, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		if core.IsSQLiteConflict(err) || strings.Contains(strings.ToLower(err.Error()), "unique") {
			return Node{}, ErrNodeExists
		}
		return Node{}, fmt.Errorf("创建 AgentDock 节点: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Node{}, fmt.Errorf("提交 AgentDock 配对事务: %w", err)
	}
	return s.Get(ctx, nodeID)
}

func (s *Store) Update(ctx context.Context, id string, input UpdateInput) (Node, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return Node{}, invalid("节点 ID 不能为空")
	}
	if input.Name == nil && input.Enabled == nil {
		return Node{}, invalid("至少提交一个需要更新的节点字段")
	}

	updates := make([]string, 0, 3)
	args := make([]any, 0, 4)
	if input.Name != nil {
		name := strings.TrimSpace(*input.Name)
		if !protocol.ValidNodeName(name) {
			return Node{}, invalid("节点名称必须为 1 到 100 个字符")
		}
		updates = append(updates, "name = ?")
		args = append(args, name)
	}
	if input.Enabled != nil {
		enabled := 0
		if *input.Enabled {
			enabled = 1
		}
		updates = append(updates, "enabled = ?")
		args = append(args, enabled)
	}
	updates = append(updates, "updated_at = ?")
	args = append(args, s.now().UTC().Format(time.RFC3339Nano), id)
	result, err := s.db.ExecContext(ctx, `UPDATE agentdock_devices SET `+strings.Join(updates, ", ")+` WHERE id = ?`, args...)
	if err != nil {
		return Node{}, fmt.Errorf("更新 AgentDock 节点: %w", err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		return Node{}, ErrNodeNotFound
	}
	return s.Get(ctx, id)
}

func (s *Store) UpdateHello(ctx context.Context, nodeID string, hello Hello) (Node, error) {
	node, err := s.Get(ctx, nodeID)
	if err != nil {
		return Node{}, err
	}
	if !node.Enabled {
		return Node{}, ErrNodeDisabled
	}
	if strings.TrimSpace(hello.DeviceID) != node.DeviceID {
		return Node{}, invalid("设备身份与配对记录不一致")
	}
	capabilities, err := json.Marshal(normalizeCapabilities(hello.Capabilities))
	if err != nil {
		return Node{}, fmt.Errorf("编码 AgentDock 能力: %w", err)
	}
	bridgeCapabilities, err := json.Marshal(normalizeCapabilities(hello.BridgeCapabilities))
	if err != nil {
		return Node{}, fmt.Errorf("编码 AgentDock Bridge 能力: %w", err)
	}
	uiResources, err := validateUIResources(hello.UIResources)
	if err != nil {
		return Node{}, err
	}
	encodedUIResources, err := json.Marshal(uiResources)
	if err != nil {
		return Node{}, fmt.Errorf("编码 AgentDock UI resource 能力: %w", err)
	}
	now := s.now().UTC()
	descriptors, err := json.Marshal(hello.Tools)
	if err != nil {
		return Node{}, fmt.Errorf("编码 AgentDock 工具契约: %w", err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Node{}, fmt.Errorf("开始更新 AgentDock 握手事务: %w", err)
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `UPDATE agentdock_devices SET version = ?, protocol_version = ?, os = ?, arch = ?,
		capabilities_json = ?, tool_contract_hash = ?, last_seen_at = ?, updated_at = ? WHERE id = ?`,
		strings.TrimSpace(hello.Version), strings.TrimSpace(hello.ProtocolVersion), strings.TrimSpace(hello.OS), strings.TrimSpace(hello.Arch),
		string(capabilities), strings.TrimSpace(hello.ToolContractHash), now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano), nodeID)
	if err != nil {
		return Node{}, fmt.Errorf("更新 AgentDock 节点握手信息: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO agentdock_tool_contracts(node_id, descriptors_json, updated_at)
		VALUES(?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET descriptors_json = excluded.descriptors_json, updated_at = excluded.updated_at`,
		nodeID, string(descriptors), now.Format(time.RFC3339Nano))
	if err != nil {
		return Node{}, fmt.Errorf("保存 AgentDock 工具契约: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO agentdock_ui_resources(node_id, resources_json, updated_at)
		VALUES(?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET resources_json = excluded.resources_json, updated_at = excluded.updated_at`,
		nodeID, string(encodedUIResources), now.Format(time.RFC3339Nano))
	if err != nil {
		return Node{}, fmt.Errorf("保存 AgentDock UI resource 能力: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO agentdock_bridge_capabilities(node_id, capabilities_json, updated_at)
		VALUES(?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET capabilities_json = excluded.capabilities_json, updated_at = excluded.updated_at`,
		nodeID, string(bridgeCapabilities), now.Format(time.RFC3339Nano))
	if err != nil {
		return Node{}, fmt.Errorf("保存 AgentDock Bridge 能力: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Node{}, fmt.Errorf("提交 AgentDock 握手事务: %w", err)
	}
	return s.Get(ctx, nodeID)
}

func (s *Store) ToolDescriptors(ctx context.Context, nodeID string) ([]ToolDescriptor, error) {
	var encoded string
	err := s.db.QueryRowContext(ctx, `SELECT descriptors_json FROM agentdock_tool_contracts WHERE node_id = ?`, strings.TrimSpace(nodeID)).Scan(&encoded)
	if errors.Is(err, sql.ErrNoRows) {
		return []ToolDescriptor{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取 AgentDock 工具契约: %w", err)
	}
	var descriptors []ToolDescriptor
	if err := json.Unmarshal([]byte(encoded), &descriptors); err != nil {
		return nil, fmt.Errorf("解析 AgentDock 工具契约: %w", err)
	}
	return descriptors, nil
}

func (s *Store) UIResources(ctx context.Context, nodeID string) ([]UIResourceCapability, error) {
	var encoded string
	err := s.db.QueryRowContext(ctx, `SELECT resources_json FROM agentdock_ui_resources WHERE node_id = ?`, strings.TrimSpace(nodeID)).Scan(&encoded)
	if errors.Is(err, sql.ErrNoRows) {
		return []UIResourceCapability{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取 AgentDock UI resource 能力: %w", err)
	}
	var resources []UIResourceCapability
	if err := json.Unmarshal([]byte(encoded), &resources); err != nil {
		return nil, fmt.Errorf("解析 AgentDock UI resource 能力: %w", err)
	}
	return resources, nil
}

func (s *Store) BridgeCapabilities(ctx context.Context, nodeID string) ([]string, error) {
	var encoded string
	err := s.db.QueryRowContext(ctx, `SELECT capabilities_json FROM agentdock_bridge_capabilities WHERE node_id = ?`, strings.TrimSpace(nodeID)).Scan(&encoded)
	if errors.Is(err, sql.ErrNoRows) {
		return []string{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取 AgentDock Bridge 能力: %w", err)
	}
	var capabilities []string
	if err := json.Unmarshal([]byte(encoded), &capabilities); err != nil {
		return nil, fmt.Errorf("解析 AgentDock Bridge 能力: %w", err)
	}
	return capabilities, nil
}

func (s *Store) Touch(ctx context.Context, nodeID string) error {
	now := s.now().UTC().Format(time.RFC3339Nano)
	result, err := s.db.ExecContext(ctx, `UPDATE agentdock_devices SET last_seen_at = ?, updated_at = ? WHERE id = ? AND enabled = 1`, now, now, nodeID)
	if err != nil {
		return fmt.Errorf("更新 AgentDock 节点心跳: %w", err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		return ErrNodeNotFound
	}
	return nil
}

func (s *Store) Delete(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("开始删除 AgentDock 节点事务: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM agentdock_tool_contracts WHERE node_id = ?`, id); err != nil {
		return fmt.Errorf("删除 AgentDock 工具契约: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM agentdock_ui_resources WHERE node_id = ?`, id); err != nil {
		return fmt.Errorf("删除 AgentDock UI resource 能力: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM agentdock_bridge_capabilities WHERE node_id = ?`, id); err != nil {
		return fmt.Errorf("删除 AgentDock Bridge 能力: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM auth_tokens WHERE subject_type = 'device' AND subject_id = ?`, id); err != nil {
		return fmt.Errorf("删除 AgentDock Device Token: %w", err)
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM agentdock_devices WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除 AgentDock 节点: %w", err)
	}
	changed, _ := result.RowsAffected()
	if changed != 1 {
		return ErrNodeNotFound
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交删除 AgentDock 节点事务: %w", err)
	}
	return nil
}

func scanNode(scanner interface{ Scan(...any) error }) (Node, error) {
	var node Node
	var enabled int
	var capabilitiesJSON, bridgeCapabilitiesJSON, createdAt, updatedAt string
	var lastSeen sql.NullString
	if err := scanner.Scan(&node.ID, &node.DeviceID, &node.Name, &enabled, &node.Version, &node.ProtocolVersion,
		&node.OS, &node.Arch, &capabilitiesJSON, &bridgeCapabilitiesJSON, &node.ToolContractHash, &lastSeen, &createdAt, &updatedAt); err != nil {
		return Node{}, err
	}
	if err := json.Unmarshal([]byte(capabilitiesJSON), &node.Capabilities); err != nil {
		return Node{}, fmt.Errorf("解析 AgentDock 节点能力: %w", err)
	}
	if node.Capabilities == nil {
		node.Capabilities = []string{}
	}
	if err := json.Unmarshal([]byte(bridgeCapabilitiesJSON), &node.BridgeCapabilities); err != nil {
		return Node{}, fmt.Errorf("解析 AgentDock Bridge 能力: %w", err)
	}
	if node.BridgeCapabilities == nil {
		node.BridgeCapabilities = []string{}
	}
	var err error
	if node.CreatedAt, err = time.Parse(time.RFC3339Nano, createdAt); err != nil {
		return Node{}, fmt.Errorf("解析 AgentDock 节点创建时间: %w", err)
	}
	if node.UpdatedAt, err = time.Parse(time.RFC3339Nano, updatedAt); err != nil {
		return Node{}, fmt.Errorf("解析 AgentDock 节点更新时间: %w", err)
	}
	if lastSeen.Valid {
		value, err := time.Parse(time.RFC3339Nano, lastSeen.String)
		if err != nil {
			return Node{}, fmt.Errorf("解析 AgentDock 节点在线时间: %w", err)
		}
		node.LastSeenAt = &value
	}
	node.Enabled = enabled == 1
	return node, nil
}

func validateUIResources(values []UIResourceCapability) ([]UIResourceCapability, error) {
	if values == nil {
		return nil, invalid("AgentDock Bridge v2 握手必须声明 ui_resources")
	}
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		uri := value.URI
		if strings.TrimSpace(uri) != uri {
			return nil, invalid("AgentDock UI resource URI 不能包含首尾空白: " + uri)
		}
		parsed, err := url.Parse(uri)
		if err != nil || parsed.Scheme != "ui" || parsed.Host == "" {
			return nil, invalid("AgentDock UI resource URI 无效: " + uri)
		}
		if value.Contract == "" || strings.TrimSpace(value.Contract) != value.Contract {
			return nil, invalid("AgentDock UI resource contract 无效: " + uri)
		}
		if value.MIMEType == "" || strings.TrimSpace(value.MIMEType) != value.MIMEType {
			return nil, invalid("AgentDock UI resource MIME type 无效: " + uri)
		}
		if _, _, err := mime.ParseMediaType(value.MIMEType); err != nil {
			return nil, invalid("AgentDock UI resource MIME type 无效: " + uri)
		}
		if _, duplicate := seen[uri]; duplicate {
			return nil, invalid("AgentDock UI resource 重复声明: " + uri)
		}
		seen[uri] = struct{}{}
	}
	// 握手层只验证结构，不按当前 Nexus renderer catalog 过滤或改写能力。
	// 这样新 URI / contract / MIME 可以被旧 Nexus 原样持久化，真正渲染时再做精确匹配。
	return append([]UIResourceCapability(nil), values...), nil
}

func normalizeCapabilities(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func randomPairingCode() (string, error) {
	value, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", fmt.Errorf("生成 AgentDock 配对码: %w", err)
	}
	return fmt.Sprintf("%06d", value.Int64()), nil
}

// normalizePairingCode 去除首尾空白和中间空格（兼容用户输入如 "123 456"）并校验 6 位纯数字。
func normalizePairingCode(raw string) (string, bool) {
	code := strings.ReplaceAll(strings.TrimSpace(raw), " ", "")
	if len(code) != 6 {
		return "", false
	}
	for i := range code {
		if code[i] < '0' || code[i] > '9' {
			return "", false
		}
	}
	return code, true
}

// pairingCodeHash 使用服务端专用密钥对 6 位配对码计算 HMAC-SHA256，防止数据库泄露后被离线枚举。
func (s *Store) pairingCodeHash(code string) (string, error) {
	key, err := s.pairingHMACKey()
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(code))
	return hex.EncodeToString(mac.Sum(nil)), nil
}

func (s *Store) pairingHMACKey() ([]byte, error) {
	s.secretMu.Lock()
	defer s.secretMu.Unlock()
	if len(s.pairingKey) == sha256.Size {
		return s.pairingKey, nil
	}
	if s.dataDir == "" {
		// 未配置数据目录的纯内存测试环境使用进程内随机 32 字节密钥，避免退回裸 SHA-256。
		key := make([]byte, sha256.Size)
		if _, err := rand.Read(key); err != nil {
			return nil, fmt.Errorf("生成内存 AgentDock 配对码 HMAC 密钥: %w", err)
		}
		s.pairingKey = key
		return s.pairingKey, nil
	}
	key, err := loadOrCreateSecretFile(s.dataDir, pairingCodeHMACKeyFile, "NexusDock pairing code HMAC key")
	if err != nil {
		return nil, err
	}
	s.pairingKey = key
	return s.pairingKey, nil
}
