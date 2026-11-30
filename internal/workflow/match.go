package workflow

import (
	"context"
	"fmt"
	"sort"
	"strings"
)

// Match 对当前全部模板按目标做词法 + 向量打分，返回按分数降序的候选。
// 没有任何语义命中时退回“弱证据”候选，保证 match 总能给出可解释的下一步建议而不是空结果。
func (r *Registry) Match(ctx context.Context, ai AIConfig, goal, device, taskType string) ([]Candidate, error) {
	// 模板目录与向量索引文件在同一把锁内读取，保证 match 看到的模板集合
	// 与向量索引一致；embedding 网络调用必须放在锁外，避免阻塞发布/删除。
	r.mu.Lock()
	templates, err := r.listLocked()
	if err != nil {
		r.mu.Unlock()
		return nil, err
	}
	generation := templateGeneration(templates)
	var index *VectorIndex
	if ai.VectorEnabled() && strings.TrimSpace(goal) != "" {
		if loaded, loadErr := r.loadVectorIndex(ai.Model, generation); loadErr == nil && len(loaded.Documents) > 0 {
			index = &loaded
		}
	}
	r.mu.Unlock()

	var scores map[string]float64
	if index != nil {
		scores = vectorScores(ctx, ai, *index, goal, device, taskType)
	}

	query := matchText(strings.Join([]string{goal, taskType, device}, " "))
	out := []Candidate{}
	fallback := []Candidate{}
	for _, t := range templates {
		score := 0
		semantic := false
		reasons := []string{}
		for _, keyword := range t.Match.Keywords {
			keyword = strings.TrimSpace(keyword)
			if keyword != "" && strings.Contains(query, matchText(keyword)) {
				if weakKeyword(keyword) {
					score += 15
					reasons = append(reasons, "context_keyword:"+keyword)
					continue
				}
				score += 15
				semantic = true
				reasons = append(reasons, "keyword:"+keyword)
			}
		}
		if containsHint([]string{t.Match.Type}, taskType) {
			score += 80
			semantic = true
			reasons = append(reasons, "type:"+taskType)
		}
		if vectorScore := scores[t.ID]; vectorScore >= 0.55 {
			score += vectorBonus(vectorScore)
			semantic = true
			reasons = append(reasons, fmt.Sprintf("vector:%.2f", vectorScore))
		}
		if containsHint(t.Match.Devices, device) {
			score += 5
			reasons = append(reasons, "device:"+device)
		}
		if score > 0 && len(reasons) > 0 {
			c := Candidate{ID: t.ID, Score: score, Reason: strings.Join(reasons, ", ")}
			if semantic {
				out = append(out, c)
			} else {
				fallback = append(fallback, c)
			}
		}
	}
	if len(out) == 0 {
		out = fallback
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Score == out[j].Score {
			return out[i].ID < out[j].ID
		}
		return out[i].Score > out[j].Score
	})
	return out, nil
}

func matchText(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func containsHint(items []string, needle string) bool {
	needle = matchText(needle)
	if needle == "" {
		return false
	}
	for _, item := range items {
		if matchText(item) == needle {
			return true
		}
	}
	return false
}

func weakKeyword(keyword string) bool {
	switch matchText(keyword) {
	case "windows", "linux", "macos", "android", "device", "host", "node":
		return true
	default:
		return false
	}
}

func vectorBonus(score float64) int {
	bonus := int(score * 60)
	if bonus < 10 {
		return 10
	}
	if bonus > 60 {
		return 60
	}
	return bonus
}
