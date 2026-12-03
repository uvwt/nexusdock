package auth

import "strings"

const (
	MCPAccessFull     = "full"
	MCPAccessReadOnly = "readonly"
)

// NormalizeMCPAccessLevel 只接受两档。空值按 full 处理，方便存量授权表单和旧调用不传档位时保持完全访问。
func NormalizeMCPAccessLevel(value string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "", MCPAccessFull:
		return MCPAccessFull, true
	case MCPAccessReadOnly:
		return MCPAccessReadOnly, true
	default:
		return "", false
	}
}
