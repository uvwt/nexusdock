import { useTranslation } from 'react-i18next';
import { CircleAlert, Smartphone } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';

export type RuntimeCapabilityKind = 'tasks' | 'plugins' | 'skills' | 'mcp' | 'diagnostics';

export default function RuntimeUnsupportedCard({
  capability,
  isPhone = false,
}: {
  capability: RuntimeCapabilityKind;
  isPhone?: boolean;
}) {
  const { t } = useTranslation();

  let title = '';
  let description = '';

  // 手机节点与非手机窄能力节点分别给出明确文案，避免对手机端出现“请更新 AgentDock”等误导提示。
  if (isPhone) {
    switch (capability) {
      case 'tasks':
        title = t('Phone nodes do not support Task Center');
        description = t('Phone nodes only support mobile capabilities and do not support desktop task management.');
        break;
      case 'plugins':
        title = t('Phone nodes do not support Plugin management');
        description = t('Phone nodes only support mobile capabilities and do not support desktop plugin management.');
        break;
      case 'skills':
        title = t('Phone nodes do not support Skill management');
        description = t('Phone nodes only support mobile capabilities and do not support desktop skill management.');
        break;
      case 'mcp':
        title = t('Phone nodes do not support MCP management');
        description = t('Phone nodes only support mobile capabilities and do not support desktop MCP management.');
        break;
      case 'diagnostics':
        title = t('Phone nodes do not support remote diagnostics');
        description = t('Phone nodes only support mobile capabilities and do not support desktop remote diagnostics.');
        break;
    }
  } else {
    switch (capability) {
      case 'tasks':
        title = t('Task Center unavailable on this node');
        description = t('This node does not expose desktop task management capabilities.');
        break;
      case 'plugins':
        title = t('Plugin management unavailable on this node');
        description = t('This node does not expose desktop plugin management capabilities.');
        break;
      case 'skills':
        title = t('Skill management unavailable on this node');
        description = t('This node does not expose desktop skill management capabilities.');
        break;
      case 'mcp':
        title = t('MCP management unavailable on this node');
        description = t('This node does not expose desktop MCP management capabilities.');
        break;
      case 'diagnostics':
        title = t('Remote diagnostics unavailable on this node');
        description = t('This node does not expose desktop remote diagnostics capabilities.');
        break;
    }
  }

  return (
    <Card className="py-2">
      <CardContent className="p-4">
        <EmptyState
          icon={isPhone ? Smartphone : CircleAlert}
          title={title}
          description={description}
        />
      </CardContent>
    </Card>
  );
}
