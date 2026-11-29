const workflow: Record<string, string> = {
  // Navigation & Drilldown
  'Template details': '模板详情',
  'Back to template list': '返回模板列表',

  // Status & Meta
  'Untitled template': '未命名模板',
  '{{count}} steps': '{{count}} 步',

  // Actions & Editor
  'Import JSON': '导入 JSON',
  'Edit JSON': '编辑 JSON',
  'Import workflow template JSON': '导入工作流模板 JSON',
  'Edit workflow template JSON': '编辑工作流模板 JSON',
  'Saving with an existing template id will overwrite the current template directly.': '使用已有模板 ID 保存将直接覆盖当前模板。',
  'Workflow template JSON': '工作流模板 JSON',
  'Save template': '保存模板',
  'Template saved.': '模板已保存。',
  'Failed to save template': '保存模板失败',
  'Delete workflow template?': '确认删除工作流模板？',
  'This will permanently delete "{{title}}" ({{id}}) and its search index entry. This action cannot be undone.': '将永久删除「{{title}}」（{{id}}）及其检索索引记录，此操作不可撤销。',
  'Template deleted.': '模板已删除。',
  'Failed to delete template': '删除模板失败',

  // Errors & Notices
  'JSON must include id.': 'JSON 需要包含 id。',
  'Failed to parse JSON': 'JSON 解析失败',
  'Failed to load workflow templates': '工作流模板读取失败',
  'Failed to load template details': '模板详情读取失败',
  'Template path copied.': '模板路径已复制。',

  // List & Search
  'Search workflow templates': '搜索工作流模板',
  'Search title or keywords': '搜索标题或关键词',
  'Verification rules': '验收规则',
  'No matching templates.': '没有匹配的模板。',

  // Detail & Empty State
  'Select template': '选择模板',
  'Select a template from the left to view execution steps.': '从左侧选择一个模板查看执行步骤。',
  'No template description.': '暂无模板说明。',

  // Sections & Matching
  'Execution steps': '执行步骤',
  'Completion conditions': '完成条件',
  'Matching and technical information': '匹配与技术信息',
  'Matching rules': '匹配规则',
  'Signals used by models to decide whether to use this template.': '模型用这些信号判断是否使用该模板。',
  'Template ID': '模板 ID',
  'File name': '文件名',
  'Copy template path': '复制模板路径',
  'View raw runtime JSON': '查看 Runtime 原始 JSON',

  // Steps & Match Views
  'Unassigned phase': '未分阶段',
  'Required': '必需',
  'Depends on {{depends}}': '依赖 {{depends}}',
  'Keywords': '关键词',
  'Devices': '运行端',
  'Task types': '任务类型',
  'Projects': '项目',
  'Priority': '优先级',
};

export default workflow;
