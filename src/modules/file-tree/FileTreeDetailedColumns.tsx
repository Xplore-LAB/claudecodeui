import { useTranslation } from 'react-i18next';

/** Rendered by FileTree in detailed view mode to label the name/size/modified/permissions columns. */
export default function FileTreeDetailedColumns() {
  const { t } = useTranslation();

  return (
    <div className="file-tree-detailed-columns sticky top-0 z-10 border-b border-border bg-background px-2 py-2">
      <div className="file-tree-detailed-grid grid border-l-2 border-transparent pr-1 text-xs font-medium text-muted-foreground">
        <div className="pl-1">{t('fileTree.name')}</div>
        <div>{t('fileTree.size')}</div>
        <div>{t('fileTree.modified')}</div>
        <div>{t('fileTree.permissions')}</div>
      </div>
    </div>
  );
}

