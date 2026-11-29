package workflow

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// OperationError 把注册表的业务失败带上稳定错误码。
// HTTP/MCP 边界负责把业务错误码映射成各自协议语义，workflow 包不依赖传输层。
type OperationError struct {
	Code string
	err  error
}

func (e *OperationError) Error() string { return e.err.Error() }
func (e *OperationError) Unwrap() error { return e.err }

func operationError(code string, err error) error {
	return &OperationError{Code: code, err: err}
}

// Registry 是 NexusDock 自有 Workflow 模板注册表：published 目录下的
// <id>.json 单文件是唯一事实来源，所有读写都经过这里的加锁方法串行执行。
type Registry struct {
	// mu 串行化全部注册表操作，避免并发覆盖保存/删除/首次迁移交错读到半更新目录状态。
	mu       sync.Mutex
	root     string
	migrated bool
}

// NewRegistry 使用组合根传入的数据目录；published 文件与向量索引都存放在其下。
func NewRegistry(root string) *Registry {
	return &Registry{root: root}
}

// Root 返回注册表根目录的绝对路径，HTTP/MCP 响应用它向用户暴露存储位置。
func (r *Registry) Root() string { return r.root }

// PublishedFilePath 返回已发布模板单文件的绝对路径（<root>/published/<id>.json）。
// 文件大小、修改时间这类元数据属于注册表的存储布局，HTTP/MCP 组装 summary 时需要用它定位真实文件。
func (r *Registry) PublishedFilePath(id string) string {
	return r.templatePath(id)
}

func (r *Registry) templatePath(id string) string {
	return filepath.Join(r.root, "published", id+".json")
}

func (r *Registry) publishIntentPath() string {
	return filepath.Join(r.root, "published", ".publish-intent.json")
}

func (r *Registry) ensureDirs() error {
	dir := filepath.Join(r.root, "published")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	// 显式收紧权限：NexusDataDir 可能位于被共享的外置卷上，
	// umask 之外再 chmod 一次，保证模板文件目录不被其他用户读取。
	return os.Chmod(dir, 0o700)
}

// Publish 按 id 新建或直接覆盖保存模板（upsert）。
// 调用方携带的 hash 与时间戳一律忽略，避免伪造元数据或复用旧哈希；
// 覆盖已有模板时保留首次 published_at 并刷新 updated_at 与 hash。
func (r *Registry) Publish(input Template) (Template, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	t := input
	t.ID = strings.TrimSpace(t.ID)
	t.Title = strings.TrimSpace(t.Title)
	t.Description = strings.TrimSpace(t.Description)
	t.LongTemplateReason = strings.TrimSpace(t.LongTemplateReason)
	t.Match.Type = strings.TrimSpace(t.Match.Type)
	t.Match.Keywords = normalizeTexts(t.Match.Keywords)
	t.Match.Devices = normalizeTexts(t.Match.Devices)
	t.CompletionConditions = normalizeTexts(t.CompletionConditions)
	t.Hash = ""
	t.PublishedAt = nil
	t.UpdatedAt = nil

	if err := r.ensureDirs(); err != nil {
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}
	if err := r.migrateLegacyLocked(); err != nil {
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}
	if err := validateTemplate(t); err != nil {
		return Template{}, operationError("INVALID_WORKFLOW_TEMPLATE", err)
	}

	now := time.Now().UTC()
	publishedAt := now
	if existing, err := r.loadLocked(t.ID); err == nil && existing.PublishedAt != nil && !existing.PublishedAt.IsZero() {
		publishedAt = existing.PublishedAt.UTC()
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}

	t.PublishedAt = &publishedAt
	t.UpdatedAt = &now
	t.Hash = templateHash(t)
	if err := writeTemplateJSON(r.templatePath(t.ID), t); err != nil {
		return Template{}, operationError("WORKFLOW_PUBLISH_FAILED", fmt.Errorf("write published template: %w", err))
	}
	return t, nil
}

// Delete 彻底删除指定 id 的模板文件，并从向量索引中移除对应文档条目。
func (r *Registry) Delete(id string) (Template, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	id = strings.TrimSpace(id)
	if !ValidToken(id) {
		return Template{}, operationError("INVALID_WORKFLOW_TEMPLATE", errors.New("invalid template id"))
	}
	if err := r.migrateLegacyLocked(); err != nil {
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}
	existing, err := r.loadLocked(id)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Template{}, operationError("WORKFLOW_TEMPLATE_NOT_FOUND", fmt.Errorf("workflow template %s was not found", id))
		}
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}
	if err := removeFile(r.templatePath(id)); err != nil {
		return Template{}, operationError("WORKFLOW_DELETE_FAILED", fmt.Errorf("delete workflow template %s: %w", id, err))
	}
	r.pruneDeletedFromVectorIndexLocked(id)
	return existing, nil
}

// Get 读取指定 ID 的当前模板。
func (r *Registry) Get(id string) (Template, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	id = strings.TrimSpace(id)
	if !ValidToken(id) {
		return Template{}, operationError("INVALID_WORKFLOW_TEMPLATE", errors.New("invalid template id"))
	}
	if err := r.migrateLegacyLocked(); err != nil {
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}
	t, err := r.loadLocked(id)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Template{}, operationError("WORKFLOW_TEMPLATE_NOT_FOUND", fmt.Errorf("workflow template %s was not found", id))
		}
		return Template{}, operationError("WORKFLOW_REGISTRY_FAILED", err)
	}
	return t, nil
}

// List 返回全部当前模板，按 ID 字典序排列。
func (r *Registry) List() ([]Template, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.listLocked()
}

func (r *Registry) listLocked() ([]Template, error) {
	if err := r.migrateLegacyLocked(); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(filepath.Join(r.root, "published"))
	if errors.Is(err, os.ErrNotExist) {
		return []Template{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := make([]Template, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || filepath.Ext(name) != ".json" || strings.HasPrefix(name, ".") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(r.root, "published", name))
		if err != nil {
			return nil, err
		}
		t, err := decodeTemplate(data)
		if err != nil {
			return nil, fmt.Errorf("read workflow template %s: %w", name, err)
		}
		out = append(out, t)
	}
	sortTemplates(out)
	return out, nil
}

func (r *Registry) loadLocked(id string) (Template, error) {
	path := r.templatePath(id)
	data, err := os.ReadFile(path)
	if err != nil {
		return Template{}, err
	}
	t, err := decodeTemplate(data)
	if err != nil {
		return Template{}, fmt.Errorf("read published workflow template %s: %w", filepath.Base(path), err)
	}
	return t, nil
}

// legacyTemplateCandidate 仅用于启动/首次访问时把旧版 <id>@<version>.json 拍平迁移。
type legacyTemplateCandidate struct {
	fileName string
	version  string
	status   string
	template Template
}

// migrateLegacyLocked 扫描 published/ 目录中的存量 <id>@<version>.json 文件与残留
// .publish-intent.json：
// - 每个 id 仅保留 status=="active"（或缺失 status 字段）中版本号最高的一份，转为 <id>.json；
// - 若同 id 已存在新格式 <id>.json，则保留新文件并只清理旧版文件；
// - 全部历史版本均已 retired 的 id 直接清理旧文件；
// - 迁移完成后置 r.migrated=true，后续访问不再重复扫描。
func (r *Registry) migrateLegacyLocked() error {
	if r.migrated {
		return nil
	}
	dir := filepath.Join(r.root, "published")
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		r.migrated = true
		return nil
	}
	if err != nil {
		return err
	}

	// 单文件 upsert 不再需要跨版本退役的 .publish-intent.json。
	_ = removeFile(r.publishIntentPath())

	existingFlat := make(map[string]struct{})
	legacyByID := make(map[string][]legacyTemplateCandidate)
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || filepath.Ext(name) != ".json" || strings.HasPrefix(name, ".") {
			continue
		}
		stem := strings.TrimSuffix(name, ".json")
		at := strings.IndexByte(stem, '@')
		if at < 0 {
			existingFlat[stem] = struct{}{}
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return fmt.Errorf("read legacy workflow template %s: %w", name, err)
		}
		t, version, status, err := decodeTemplateWithLegacyMeta(data)
		if err != nil {
			return fmt.Errorf("decode legacy workflow template %s: %w", name, err)
		}
		if strings.TrimSpace(t.ID) == "" {
			t.ID = strings.TrimSpace(stem[:at])
		}
		if version == "" {
			version = strings.TrimSpace(stem[at+1:])
		}
		legacyByID[t.ID] = append(legacyByID[t.ID], legacyTemplateCandidate{
			fileName: name,
			version:  version,
			status:   strings.ToLower(strings.TrimSpace(status)),
			template: t,
		})
	}

	for id, candidates := range legacyByID {
		if _, hasFlat := existingFlat[id]; !hasFlat {
			var winner *legacyTemplateCandidate
			for i := range candidates {
				c := &candidates[i]
				// 仅保留 active（或旧文件未写 status）；retired 历史版本全部清理。
				if c.status == "retired" {
					continue
				}
				if winner == nil || isNewerLegacyCandidate(*c, *winner) {
					winner = c
				}
			}
			if winner != nil {
				migrated := winner.template
				if migrated.PublishedAt != nil && (migrated.UpdatedAt == nil || migrated.UpdatedAt.IsZero()) {
					ts := migrated.PublishedAt.UTC()
					migrated.UpdatedAt = &ts
				}
				migrated.Hash = templateHash(migrated)
				if err := writeTemplateJSON(r.templatePath(id), migrated); err != nil {
					return fmt.Errorf("migrate legacy workflow template %s: %w", id, err)
				}
			}
		}
		for _, c := range candidates {
			if err := removeFile(filepath.Join(dir, c.fileName)); err != nil {
				return fmt.Errorf("remove legacy workflow template %s: %w", c.fileName, err)
			}
		}
	}

	r.migrated = true
	return nil
}

func isNewerLegacyCandidate(a, b legacyTemplateCandidate) bool {
	if cmp := compareLegacyVersions(a.version, b.version); cmp != 0 {
		return cmp > 0
	}
	ta := templateSortTime(a.template)
	tb := templateSortTime(b.template)
	if !ta.Equal(tb) {
		return ta.After(tb)
	}
	return a.fileName > b.fileName
}

func templateSortTime(t Template) time.Time {
	if t.UpdatedAt != nil && !t.UpdatedAt.IsZero() {
		return t.UpdatedAt.UTC()
	}
	if t.PublishedAt != nil && !t.PublishedAt.IsZero() {
		return t.PublishedAt.UTC()
	}
	return time.Time{}
}

// DecodeTemplateStrict 供 HTTP/MCP 边界解码调用方提交的模板：容忍并忽略历史字段
// version/status/retired_at/source_evolution_id，其余未知字段仍然严格拒绝。
func DecodeTemplateStrict(data []byte) (Template, error) {
	return decodeTemplate(data)
}

func decodeTemplate(data []byte) (Template, error) {
	t, _, _, err := decodeTemplateWithLegacyMeta(data)
	return t, err
}

func decodeTemplateWithLegacyMeta(data []byte) (Template, string, string, error) {
	cleaned, version, status, err := stripLegacyTemplateFields(data)
	if err != nil {
		return Template{}, "", "", err
	}
	var t Template
	dec := json.NewDecoder(bytes.NewReader(cleaned))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&t); err != nil {
		return Template{}, "", "", err
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		if err == nil {
			return Template{}, "", "", errors.New("workflow template contains multiple JSON values")
		}
		return Template{}, "", "", fmt.Errorf("read trailing workflow template data: %w", err)
	}
	return t, version, status, nil
}

func stripLegacyTemplateFields(data []byte) ([]byte, string, string, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return data, "", "", nil
	}
	var version, status string
	if v, ok := raw["version"]; ok {
		_ = json.Unmarshal(v, &version)
	}
	if s, ok := raw["status"]; ok {
		_ = json.Unmarshal(s, &status)
	}
	changed := false
	for _, legacyKey := range []string{"version", "status", "retired_at", "source_evolution_id"} {
		if _, ok := raw[legacyKey]; ok {
			delete(raw, legacyKey)
			changed = true
		}
	}
	if !changed {
		return data, version, status, nil
	}
	cleaned, err := json.Marshal(raw)
	if err != nil {
		return nil, "", "", err
	}
	return cleaned, version, status, nil
}

// pruneDeletedFromVectorIndexLocked 在删除模板后顺带移除向量索引中对应的文档条目。
// 索引缺失或解析失败时静默跳过，不阻断删除主流程；索引 generation 会在写回时同步更新。
func (r *Registry) pruneDeletedFromVectorIndexLocked(id string) {
	data, err := os.ReadFile(r.vectorIndexPath())
	if err != nil {
		return
	}
	var idx VectorIndex
	if err := json.Unmarshal(data, &idx); err != nil || len(idx.Documents) == 0 {
		return
	}
	changed := false
	if _, ok := idx.Documents[id]; ok {
		delete(idx.Documents, id)
		changed = true
	}
	for key, doc := range idx.Documents {
		if doc.ID == id || strings.HasPrefix(key, id+"@") {
			delete(idx.Documents, key)
			changed = true
		}
	}
	if !changed {
		return
	}
	if len(idx.Documents) == 0 {
		idx.Dimension = 0
	}
	if templates, err := r.listLocked(); err == nil {
		idx.Generation = templateGeneration(templates)
		idx.UpdatedAt = time.Now().UTC()
	}
	_ = writeTemplateJSON(r.vectorIndexPath(), idx)
}

// writeTemplateJSON 用“临时文件 + rename + 目录 fsync”的原子写法落盘，
// 进程崩溃或断电都不会留下半截模板文件被后续读取。
func writeTemplateJSON(path string, value any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*.json")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, path); err != nil {
		return err
	}
	return syncDir(path)
}

func removeFile(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return syncDir(path)
}

func syncDir(path string) error {
	if runtime.GOOS == "windows" {
		// Windows 不支持对目录句柄调用 FlushFileBuffers（会返回 Access is denied）。
		return nil
	}
	directory, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}
