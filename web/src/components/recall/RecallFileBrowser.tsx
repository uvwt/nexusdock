import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, Plus, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { RecallEntry, RecallWorkspaceViewModel } from './types';
import { nameOf, normalizePath } from './utils';

type Props = Pick<RecallWorkspaceViewModel, 'state' | 'fileEntries' | 'detailOpen' | 'actions'>;

type RecallTreeNode = {
  name: string;
  path: string;
  folders: RecallTreeNode[];
  files: RecallEntry[];
  fileCount: number;
};

type MutableRecallTreeNode = RecallTreeNode & {
  folderMap: Map<string, MutableRecallTreeNode>;
  folders: MutableRecallTreeNode[];
};

function createFolderNode(name: string, path: string): MutableRecallTreeNode {
  return { name, path, folders: [], files: [], fileCount: 0, folderMap: new Map() };
}

function comparePath(a: string, b: string): number {
  return a.localeCompare(b);
}

function buildRecallTree(entries: RecallEntry[], rootName: string): { root: RecallTreeNode; folderCount: number } {
  const root = createFolderNode(rootName, '');
  let folderCount = 0;

  for (const entry of entries) {
    const parts = normalizePath(entry.path).split('/').filter(Boolean);
    parts.pop();
    let parent = root;
    let currentPath = '';

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let folder = parent.folderMap.get(part);
      if (!folder) {
        folder = createFolderNode(part, currentPath);
        parent.folderMap.set(part, folder);
        parent.folders.push(folder);
        folderCount += 1;
      }
      parent = folder;
    }
    parent.files.push(entry);
  }

  function finalize(node: MutableRecallTreeNode): RecallTreeNode {
    const childFolders = [...node.folders].sort((a, b) => comparePath(a.name, b.name));
    const files = [...node.files].sort((a, b) => comparePath(nameOf(a.path), nameOf(b.path)));

    let fileCount = files.length;
    const folders = childFolders.map((folder) => {
      const finalized = finalize(folder);
      fileCount += finalized.fileCount;
      return finalized;
    });

    return { name: node.name, path: node.path, folders, files, fileCount };
  }

  return { root: finalize(root), folderCount };
}

function collectFolderPaths(node: RecallTreeNode): string[] {
  return node.folders.flatMap((folder) => [folder.path, ...collectFolderPaths(folder)]);
}

function defaultCollapsedFolders(root: RecallTreeNode): Set<string> {
  const collapsed = new Set<string>();
  function visit(folder: RecallTreeNode, depth: number) {
    if (depth >= 1) collapsed.add(folder.path);
    folder.folders.forEach((child) => visit(child, depth + 1));
  }
  root.folders.forEach((folder) => visit(folder, 0));
  return collapsed;
}

function parentFolderPaths(path: string): string[] {
  const parts = normalizePath(path).split('/').filter(Boolean);
  parts.pop();
  let current = '';
  return parts.map((part) => {
    current = current ? `${current}/${part}` : part;
    return current;
  });
}

function parentPath(path: string, rootFallback: string): string {
  const parts = normalizePath(path).split('/').filter(Boolean);
  parts.pop();
  return parts.join('/') || rootFallback;
}

export default function RecallFileBrowser({ state, fileEntries, detailOpen, actions }: Props) {
  const { t } = useTranslation();
  const searchActive = Boolean(state.appliedQuery);
  const rootName = t('Recall Library');
  const rootFallback = t('Root directory');
  const { root, folderCount } = useMemo(() => buildRecallTree(fileEntries, rootName), [fileEntries, rootName]);
  const folderPaths = useMemo(() => collectFolderPaths(root), [root]);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const initializedTree = useRef(false);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const allCollapsed = folderPaths.length > 0 && folderPaths.every((path) => collapsedFolders.has(path));
  const resultSummary = searchActive
    ? t('“{{query}}” · {{count}} results', { query: state.appliedQuery, count: fileEntries.length })
    : t('{{folders}} folders / {{files}} files', { folders: folderCount, files: fileEntries.length });

  useEffect(() => {
    if (initializedTree.current || searchActive || fileEntries.length === 0) return;
    setCollapsedFolders(defaultCollapsedFolders(root));
    initializedTree.current = true;
  }, [fileEntries.length, root, searchActive]);

  useEffect(() => {
    if (searchActive || !state.current?.path) return;
    const ancestors = parentFolderPaths(state.current.path);
    if (ancestors.length === 0) return;
    setCollapsedFolders((current) => {
      const next = new Set(current);
      let changed = false;
      for (const path of ancestors) {
        if (!next.delete(path)) continue;
        changed = true;
      }
      return changed ? next : current;
    });
  }, [searchActive, state.current?.path]);

  useEffect(() => {
    if (searchActive || !state.current?.path) return;
    const timer = window.setTimeout(() => {
      const tree = treeRef.current;
      const scroller = scrollerRef.current;
      const active = Array.from(tree?.querySelectorAll<HTMLButtonElement>('[data-recall-path]') || [])
        .find((item) => item.dataset.recallPath === state.current?.path);
      if (!active || !scroller) return;

      const itemRect = active.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      if (itemRect.top < scrollerRect.top + 8) {
        scroller.scrollTop -= scrollerRect.top + 8 - itemRect.top;
      } else if (itemRect.bottom > scrollerRect.bottom - 8) {
        scroller.scrollTop += itemRect.bottom - scrollerRect.bottom + 8;
      }
    }, 50);
    return () => window.clearTimeout(timer);
  }, [searchActive, state.current?.path]);

  function handleTreeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || target.getAttribute('role') !== 'treeitem') return;

    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'))
      .filter((item) => !item.disabled && item.offsetParent !== null);
    const index = items.indexOf(target);
    if (index < 0) return;

    const focusItem = (nextIndex: number) => {
      const item = items[nextIndex];
      if (!item) return;
      event.preventDefault();
      item.focus();
    };

    if (event.key === 'ArrowDown') {
      focusItem(Math.min(index + 1, items.length - 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      focusItem(Math.max(index - 1, 0));
      return;
    }
    if (event.key === 'Home') {
      focusItem(0);
      return;
    }
    if (event.key === 'End') {
      focusItem(items.length - 1);
      return;
    }

    const level = Number(target.getAttribute('aria-level') || '1');
    const expanded = target.getAttribute('aria-expanded');
    if (event.key === 'ArrowRight') {
      if (expanded === 'false') {
        event.preventDefault();
        target.click();
        return;
      }
      if (expanded === 'true') {
        const childIndex = items.findIndex((item, itemIndex) => itemIndex > index && Number(item.getAttribute('aria-level') || '1') === level + 1);
        if (childIndex >= 0) focusItem(childIndex);
      }
      return;
    }
    if (event.key !== 'ArrowLeft') return;
    if (expanded === 'true') {
      event.preventDefault();
      target.click();
      return;
    }
    for (let itemIndex = index - 1; itemIndex >= 0; itemIndex -= 1) {
      if (Number(items[itemIndex].getAttribute('aria-level') || '1') !== level - 1) continue;
      focusItem(itemIndex);
      return;
    }
  }

  function toggleFolder(path: string) {
    setCollapsedFolders((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    });
  }

  function toggleAllFolders() {
    setCollapsedFolders(allCollapsed ? new Set() : new Set(folderPaths));
  }

  function renderFiles(files: RecallEntry[], depth: number) {
    return files.map((entry) => {
      const active = state.current?.path === entry.path;
      return (
        <button
          type="button"
          key={entry.path}
          style={{ paddingLeft: `${10 + depth * 16}px` }}
          role="treeitem"
          aria-level={depth + 1}
          aria-selected={active}
          aria-current={active ? 'page' : undefined}
          title={entry.path}
          data-recall-path={entry.path}
          onClick={() => actions.openRecall(entry.path)}
          className={cn(
            'flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
            active
              ? 'bg-primary/[0.08] font-semibold text-primary dark:bg-primary/15'
              : 'text-foreground hover:bg-muted/60',
          )}
        >
          <span className="size-3.5 shrink-0" aria-hidden="true" />
          <FileText className={cn('size-3.5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
          <span className="min-w-0 flex-1 truncate">{nameOf(entry.path)}</span>
        </button>
      );
    });
  }

  function renderFolder(folder: RecallTreeNode, depth: number) {
    const collapsed = collapsedFolders.has(folder.path);
    const ToggleIcon = collapsed ? ChevronRight : ChevronDown;
    const FolderIcon = collapsed ? Folder : FolderOpen;

    return (
      <div key={folder.path}>
        <button
          type="button"
          style={{ paddingLeft: `${10 + depth * 16}px` }}
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={!collapsed}
          aria-label={t('Folder {{name}}, {{count}} files', { name: folder.name, count: folder.fileCount })}
          title={folder.path}
          onClick={() => toggleFolder(folder.path)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ToggleIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {folder.fileCount}
          </span>
        </button>
        {!collapsed && (
          <div role="group">
            {folder.folders.map((child) => renderFolder(child, depth + 1))}
            {renderFiles(folder.files, depth + 1)}
          </div>
        )}
      </div>
    );
  }

  function renderSearchResults() {
    return (
      <ul
        className="grid gap-1 p-2"
        aria-label={t('Search results for “{{query}}”', { query: state.appliedQuery })}
      >
        {fileEntries.map((entry) => {
          const active = state.current?.path === entry.path;
          return (
            <li key={entry.path}>
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                title={entry.path}
                onClick={() => actions.openRecall(entry.path)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'bg-primary/[0.08] text-primary dark:bg-primary/15'
                    : 'text-foreground hover:bg-muted/60',
                )}
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
                  <FileText className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-xs font-semibold text-foreground">
                    {nameOf(entry.path)}
                  </strong>
                  <small className="block truncate text-[11px] text-muted-foreground">
                    {parentPath(entry.path, rootFallback)}
                  </small>
                </span>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  const canClearSearch = Boolean(state.query || state.appliedQuery);
  const initializingLibrary = state.loading && state.libraryEntries.length === 0;

  return (
    <Card
      aria-busy={state.loading}
      className={cn(
        'gap-0 overflow-hidden py-0',
        detailOpen ? 'hidden md:flex' : 'flex',
      )}
    >
      <header className="space-y-3 border-b border-border/70 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">{t('Recall Entries')}</h2>
            <p aria-live="polite" className="mt-0.5 truncate text-xs text-muted-foreground">
              {resultSummary}
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            onClick={actions.startNew}
            title={t('New recall entry')}
            className="shrink-0"
          >
            <Plus className="size-3.5" />
            <span>{t('New')}</span>
          </Button>
        </div>

        <form
          role="search"
          aria-label={t('Search recall entries')}
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            if (initializingLibrary) {
              event.preventDefault();
              return;
            }
            actions.searchMemories(event);
          }}
        >
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('Search recall entries')}
              value={state.query}
              onChange={(event) => actions.setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !canClearSearch) return;
                event.preventDefault();
                actions.clearSearch();
              }}
              placeholder={t('Search recall entries')}
              className={cn('h-8 pl-8 text-xs', canClearSearch && 'pr-7')}
            />
            {canClearSearch && (
              <button
                type="button"
                aria-label={t('Clear search')}
                title={t('Clear search')}
                disabled={initializingLibrary}
                onClick={actions.clearSearch}
                className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={initializingLibrary}
            aria-label={state.loading ? t('Rerun search') : t('Run search')}
            className="h-8 shrink-0 px-2.5 text-xs"
          >
            {state.loading ? t('Searching') : t('Search')}
          </Button>
        </form>

        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium">
            {searchActive ? (
              <>
                <Search className="size-3.5" />
                {t('Search results')}
              </>
            ) : (
              <>
                <FolderOpen className="size-3.5" />
                {t('Directory')}
              </>
            )}
          </span>
          {searchActive ? (
            <small role="status" className="text-xs text-muted-foreground">
              {t('{{count}} results', { count: fileEntries.length })}
            </small>
          ) : (
            <button
              type="button"
              onClick={toggleAllFolders}
              disabled={folderPaths.length === 0}
              className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {allCollapsed ? t('Expand all') : t('Collapse all')}
            </button>
          )}
        </div>
      </header>

      <div
        ref={scrollerRef}
        className="min-h-[320px] flex-1 overflow-y-auto md:max-h-[calc(100vh-280px)]"
      >
        {state.loading ? (
          <div className="space-y-2 p-3">
            <Skeleton className="h-7 w-full rounded-md" />
            <Skeleton className="h-7 w-5/6 rounded-md" />
            <Skeleton className="h-7 w-4/5 rounded-md" />
            <Skeleton className="h-7 w-full rounded-md" />
          </div>
        ) : fileEntries.length === 0 ? (
          <div className="p-3">
            <EmptyState
              icon={Search}
              title={searchActive ? t('No matching recall entries') : t('Recall library is empty')}
              description={
                searchActive
                  ? t('No files found matching “{{query}}”.', { query: state.appliedQuery })
                  : t('Create your first recall entry, then browse it here.')
              }
              action={
                searchActive ? (
                  <Button type="button" variant="outline" size="sm" onClick={actions.clearSearch}>
                    {t('View all files')}
                  </Button>
                ) : undefined
              }
              className="px-4 py-8"
            />
          </div>
        ) : searchActive ? (
          renderSearchResults()
        ) : (
          <div
            ref={treeRef}
            className="space-y-0.5 p-2"
            role="tree"
            aria-label={t('Recall library file tree')}
            onKeyDown={handleTreeKeyDown}
          >
            {root.folders.map((folder) => renderFolder(folder, 0))}
            {renderFiles(root.files, 0)}
          </div>
        )}
      </div>
    </Card>
  );
}
