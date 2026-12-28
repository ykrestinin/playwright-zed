import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CodeAction,
  CodeActionKind,
  CodeLens,
  Command,
  createConnection,
  InitializeParams,
  InitializeResult,
  InlayHint,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  WorkspaceFolder,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
  ALL_COMMANDS,
  COMMAND_ENABLE_DISCOVERY,
  COMMAND_RERUN_LAST,
  COMMAND_RUN_AT_CURSOR,
  COMMAND_RUN_FILE,
  COMMAND_SELECT_ALL_PROJECTS,
  COMMAND_SHOW_LAST_RUN_OUTPUT,
  COMMAND_SHOW_TRACE,
  COMMAND_TOGGLE_PROJECT,
  COMMAND_TOGGLE_TRACE_VIEWER,
  COMMAND_TOGGLE_SHOW_BROWSER,
  COMMAND_CLOSE_ALL_BROWSERS,
  COMMAND_RERUN_FAILED,
  COMMAND_UPDATE_SNAPSHOTS,
  COMMAND_TOGGLE_WATCH,
  COMMAND_STOP_WATCHING,
  COMMAND_PICK_LOCATOR,
  COMMAND_CANCEL_PICK_LOCATOR,
  COMMAND_HIGHLIGHT_LOCATOR,
  COMMAND_HIDE_HIGHLIGHT,
  COMMAND_SHOW_MORE,
  COMMAND_SHOW_OPTIONS,
  COMMAND_TOGGLE_OPTIONS,
  COMMAND_SELECT_CONFIG,
  countSelectedTests,
  describeTarget,
  failedTargets,
  locationForTargets,
  resolveStepReporterPath,
  resolveTestLocation,
} from './commands';
import { dropFileResults, formatHover, mergeResults, resultKey } from './hover';
import { editorPathsFor } from './paths';
import { testSymbols } from './symbols';
import { DebugControllerClient, locatorAt } from './controller';
import { describeItem, resolveTargets, sameItem, toggleItem, triggeredItems, type WatchItem } from './watch';
import { runList } from './discovery';
import { allSelected, isTestSelected, parseProjectsSetting, resolveSelection, selectAll, toggleProject } from './selection';
import { readBrowserPreference, readConfigChoices, readSelections, readTracePreference, stateDir, writeBrowserPreference, writeConfigChoice, writeSelection, writeTracePreference } from './store';
import { BrowserServers, bothOnKey, parseReuseBrowserSetting, resolveBrowserPreference } from './browser';
import { ViewerSessions, latestTraceFor, parseShowTraceSetting, resolveTracePreference, showOutcomeWarning, traceToOpen } from './trace';
import { DISCOVERY_NOT_NOW, DISCOVERY_RUN, Reporter, failureLabel } from './reporting';
import { RunManager, emptyCounts, stripAnsi, summarize } from './runner';
import { applyEvent, clearFile, createMarks, endRun, hintsFor, startRun as beginMarks } from './marks';
import { LiveRun, liveFiles, takeRerunRequest, viewerOpen, writeLauncher } from './live';
import { formatRunLog, runLogFor, writeRunLog } from './output';
import { editorHasTrustGate } from './trust';
import type { BrowserPreference, DiscoveredTest, PlaywrightConfig, ProjectSelection, RunRequest, RunResult, RunTrigger, TestLocation, TracePreference, Workspace } from './types';
import { formatVersion } from './version';
import { activeConfig, alternatives, buildConfig, configForFile, configLabel, configTitle, findConfigs, groupConfigs, groupDirOf, isActive, isConfigFile, isUnderTestDirs } from './workspace';

const CODE_ACTION_KIND = 'source.playwright';
const STATUS_REQUEST = 'playwright/status';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const reporter = new Reporter(connection);

const workspaces = new Map<string, Workspace>();
const runManagers = new Map<string, RunManager>();
/** Files that currently carry `playwright` diagnostics, per workspace root. */
const publishedFiles = new Map<string, Set<string>>();
/** Document version at last open or save; used for the dirty flag. */
const savedVersion = new Map<string, number>();
const dirtyUris = new Set<string>();
/** Folders received in `initialize`, discovered after `initialized`. */
const pendingFolders: { folder: WorkspaceFolder; fromWorkspaceFolders: boolean }[] = [];
/** Feature 003: the client is a Zed release that starts this server only in trusted folders. */
let editorTrustGate = false;
/** Client name and version for log lines, from `initialize.params.clientInfo`. */
let clientLabel = 'the editor';
/** Feature 005: the `projects` default from the editor settings, null when absent. */
let settingsDefault: string[] | null = null;
/** True when the client answers `workspace/configuration` (feature 005 settings default). */
let clientSupportsConfiguration = false;
/** Avoids repeating the malformed-setting warning for the same value. */
let invalidSettingWarned = false;
/** Feature 006: the client opens files on `window/showDocument` (Zed does). */
let clientShowsDocuments = false;
/** Feature 006: the client requests `textDocument/inlayHint`; marks are pointless otherwise. */
let clientRequestsInlayHints = false;
/** Feature 006: the step reporter next to the built server files, or why it is unavailable. */
const stepReporter = resolveStepReporterPath();
/** Feature 008: the "Show trace viewer" preference (data-model "TraceViewerPreference"). */
let tracePreference: TracePreference = { enabled: false, source: 'default', updatedAt: null };
/** Feature 008: the `showTrace` value from the editor settings, null when absent or invalid. */
let traceSettingValue: boolean | null = null;
let invalidShowTraceWarned = false;
/** Feature 008: one trace viewer process per configuration, started on the first trace to show. */
const viewers = new ViewerSessions({
  onStarted: (name, pid, command) => reporter.log(`playwright: trace viewer ${name} started (pid ${pid}): ${command}`),
  onShowing: (name, tracePath) => {
    reporter.log(`playwright: trace viewer ${name} showing ${tracePath}`);
    refreshLensRows();
  },
  onDropped: (name, tracePath) => reporter.log(`playwright: trace viewer ${name} trace file disappeared before it could be shown: ${tracePath}`),
  onOutput: (name, line) => reporter.log(`playwright: trace viewer ${name}: ${line}`),
  onExit: (name, code) => {
    reporter.log(`playwright: trace viewer ${name} exited (code ${code})`);
    refreshLensRows();
  },
  onClosed: (name) => reporter.log(`playwright: trace viewer ${name} closed`),
  onFailure: (name, command, detail) => {
    reporter.log(`playwright: trace viewer ${name} failed: ${detail}`);
    refreshLensRows();
    reporter.showError(`Playwright could not start the trace viewer.\nCommand: ${command}\n${detail}`);
  },
});
/** Feature 009: the "Show browser" preference (data-model "ShowBrowserPreference"). */
let browserPreference: BrowserPreference = { enabled: false, source: 'default', updatedAt: null };
/** Feature 009: the `reuseBrowser` value from the editor settings, null when absent or invalid. */
let browserSettingValue: boolean | null = null;
let invalidReuseBrowserWarned = false;
/** Feature 009: the combination of the two preferences the "no trace while the browser is shown" warning was shown for. */
let bothOnWarnedKey: string | null = null;
/** Feature 009: one `run-server` process per configuration, started by the first run that needs it. */
const browsers = new BrowserServers({
  onStarted: (name, pid, command) => reporter.log(`playwright: browser server ${name} started (pid ${pid}): ${command}`),
  onListening: (name, endpoint) => reporter.log(`playwright: browser server ${name} listening on ${endpoint}`),
  onOutput: (name, line) => reporter.log(`playwright: browser server ${name}: ${line}`),
  onStopping: (name) => reporter.log(`playwright: browser server ${name} stopping`),
  onExit: (name, code, unexpected) => {
    reporter.log(`playwright: browser server ${name} exited (code ${code})`);
    if (!unexpected) return;
    reporter.log(`playwright: browser server ${name} exited on its own, a new one starts with the next run`);
    reporter.showWarning(`Playwright: the browser server for ${name} exited (code ${code}); a new one starts with the next run`);
  },
});

function toPath(uri: string): string | null {
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function workspaceForFile(file: string): Workspace | null {
  let best: Workspace | null = null;
  for (const ws of workspaces.values()) {
    if (isWithin(ws.rootPath, file) && (!best || ws.rootPath.length > best.rootPath.length)) best = ws;
  }
  return best;
}

function managerFor(ws: Workspace): RunManager {
  let manager = runManagers.get(ws.rootPath);
  if (!manager) {
    manager = new RunManager();
    runManagers.set(ws.rootPath, manager);
  }
  return manager;
}

async function discoverConfig(config: PlaywrightConfig): Promise<void> {
  const error = await runList(config);
  if (error) {
    reporter.log(`playwright: test discovery failed for ${config.configPath}\n${error}`);
    reporter.showWarning(`Playwright: test discovery failed for ${path.basename(config.configPath)}; see the language server log for the command and error.`);
  } else {
    reporter.info(`playwright: discovered ${config.tests.length} test(s) via ${config.configPath}`);
    reconcileSelection(config);
  }
}

/**
 * Feature 005: reconciles the project selection with the reported project list after
 * discovery (data-model.md "Reconciliation"): the remembered choice from the per-user store,
 * else the settings default, else the first project. Notices are shown once per distinct
 * change; the store is never written here.
 */
function reconcileSelection(config: PlaywrightConfig): void {
  const stored = readStoredSelection(config.configPath);
  const { selection, notice } = resolveSelection(config.projects, stored?.projects ?? null, settingsDefault, stored?.updatedAt ?? null);
  config.selection = selection;
  logSelection(config);
  const key = `${notice.dropped.join(',')}|${notice.unknown.join(',')}`;
  const changed = key !== config.noticeKey;
  config.noticeKey = key;
  if (!changed) return;
  const name = path.basename(config.configPath);
  const names = selection.projects.join(', ');
  if (notice.dropped.length > 0) {
    reporter.showInfo(`Playwright: project(s) ${notice.dropped.join(', ')} no longer exist in ${name}; selection is now ${names}`);
  }
  if (notice.unknown.length > 0) {
    reporter.showWarning(
      `Playwright: setting "projects" names ${notice.unknown.join(', ')} which ${name} does not define; available: ${config.projects.join(', ')}`,
    );
  }
}

function readStoredSelection(configPath: string): { projects: string[]; updatedAt: string } | null {
  try {
    return readSelections(stateDir())[configPath] ?? null;
  } catch (error) {
    reporter.log(`playwright: could not read ${stateDir()}: ${(error as Error).message}`);
    return null;
  }
}

function persistSelection(config: PlaywrightConfig): void {
  try {
    writeSelection(stateDir(), config.configPath, config.selection.projects);
  } catch (error) {
    reporter.log(`playwright: could not remember the project selection in ${stateDir()}: ${(error as Error).message}`);
  }
}

function logSelection(config: PlaywrightConfig): void {
  reporter.info(`playwright: projects for ${config.configPath}: ${config.selection.projects.join(', ')} (${config.selection.source})`);
}

async function discoverWorkspace(ws: Workspace): Promise<void> {
  ws.configs = [];
  for (const configPath of findConfigs(ws.rootPath)) {
    const config = buildConfig(configPath);
    if (!config) {
      reporter.info(`playwright: ${configPath} has no @playwright/test package nearby; ignoring it`);
      continue;
    }
    ws.configs.push(config);
  }
  groupConfigs(ws.configs, readConfigChoices(stateDir()));
  for (const config of ws.configs) {
    if (config.supported && !isActive(config)) reporter.info(`playwright: ${config.configPath} is not in use (${configTitle(activeConfig(ws, config))} is); choose it under Options`);
  }
  if (ws.configs.length === 0) {
    reporter.info(`playwright: no Playwright configuration found in ${ws.rootPath}`);
  }
  warnUnsupported(ws);
  if (!hasSupportedConfig(ws)) return;
  if (ws.discovery === 'enabled') {
    await discoverEnabled(ws);
    return;
  }
  // Feature 002: nothing from the workspace runs until the developer agrees. The prompt may
  // never be answered (Zed does not respond to a dismissed notification), so it is not awaited.
  if (ws.discovery === 'pending' && !ws.discoveryAsked) {
    ws.discoveryAsked = true;
    void askForDiscovery(ws);
  }
}

/** Shows the unsupported-version warning once per workspace; reading the version runs no code. */
function warnUnsupported(ws: Workspace): void {
  const unsupported = ws.configs.find((c) => !c.supported);
  if (unsupported && !ws.versionWarningShown) {
    ws.versionWarningShown = true;
    reporter.showWarning(
      `Playwright ${formatVersion(unsupported.playwrightVersion)} found; v1.38 or newer is required. Test running is disabled.`,
    );
  }
}

function hasSupportedConfig(ws: Workspace): boolean {
  return ws.configs.some((c) => c.supported);
}

function isCurrent(ws: Workspace): boolean {
  return workspaces.get(ws.rootPath) === ws;
}

/** Runs `--list` for every config in use of an enabled workspace, then refreshes lenses. */
async function discoverEnabled(ws: Workspace): Promise<void> {
  for (const config of ws.configs) {
    if (isActive(config)) await discoverConfig(config);
  }
  await reporter.refreshCodeLenses();
  // Feature 007: files the editor opened before discovery finished are served from now on
  // (the editor refetches their lenses after the refresh); name them so a user can check
  // the install path without a protocol trace (contracts/attach.md section 2).
  const served = servedOpenFiles(ws);
  if (served.length > 0) reporter.log(`playwright: ${served.length} open file(s) served after discovery: ${served.join(', ')}`);
}

/**
 * Feature 007: open documents of this workspace that lie under a discovered config's test
 * directories, relative to the workspace root, sorted. Derived from `documents` on demand.
 */
function servedOpenFiles(ws: Workspace): string[] {
  const served: string[] = [];
  for (const doc of documents.all()) {
    const file = toPath(doc.uri);
    if (!file || workspaceForFile(file) !== ws) continue;
    const config = configForFile(ws, file);
    if (!config || !config.supported || !isUnderTestDirs(config, file)) continue;
    served.push(path.relative(ws.rootPath, file).split(path.sep).join('/'));
  }
  return served.sort();
}

/** Idempotent: marks the workspace enabled and runs discovery once. */
async function enableDiscovery(ws: Workspace): Promise<void> {
  if (ws.discovery === 'enabled') return;
  ws.discovery = 'enabled';
  ws.discoverySource = 'answer';
  reporter.info(`playwright: test discovery enabled for ${ws.rootPath}`);
  await discoverEnabled(ws);
}

async function askForDiscovery(ws: Workspace): Promise<void> {
  const folderName = path.basename(ws.rootPath);
  reporter.info(
    editorTrustGate
      ? `playwright: asking before discovery in ${ws.rootPath}; the folder was not reported as a workspace folder, so Zed's trust cannot be assumed for it`
      : `playwright: asking before discovery in ${ws.rootPath}; ${clientLabel} is not known to gate language servers on folder trust`,
  );
  let answer: string | null;
  try {
    answer = await reporter.askDiscovery(folderName, ws.rootPath);
  } catch (error) {
    if (!isCurrent(ws) || ws.discovery !== 'pending') return;
    ws.discovery = 'declined';
    reporter.info(`playwright: discovery question could not be shown for ${ws.rootPath}: ${(error as Error).message}`);
    reporter.showWarning(discoveryOffMessage(folderName));
    return;
  }
  if (!isCurrent(ws)) return;
  if (answer === DISCOVERY_RUN) {
    await enableDiscovery(ws);
  } else if (answer === DISCOVERY_NOT_NOW || answer === null) {
    if (ws.discovery === 'pending') ws.discovery = 'declined';
  }
}

function discoveryOffMessage(folderName: string): string {
  return `Playwright test discovery is off for ${folderName}; use "Playwright: Enable test discovery" from the code actions menu to turn it on.`;
}

/** The workspace for `uri` when it has Playwright but discovery is not enabled, else null. */
function gatedWorkspace(uri: string): Workspace | null {
  const file = toPath(uri);
  const ws = file ? workspaceForFile(file) : null;
  if (!ws || ws.discovery === 'enabled' || !hasSupportedConfig(ws)) return null;
  return ws;
}

function refuseNotEnabled(ws: Workspace): void {
  const folderName = path.basename(ws.rootPath);
  if (ws.discovery === 'declined') {
    reporter.showWarning(`Playwright test discovery is disabled for ${folderName}; use "Playwright: Enable test discovery" from the code actions menu to turn it on.`);
  } else {
    reporter.showWarning(`Playwright test discovery has not been enabled for ${folderName}; answer the discovery question or use "Playwright: Enable test discovery" from the code actions menu.`);
  }
}

async function addWorkspace(folder: WorkspaceFolder, fromWorkspaceFolders: boolean): Promise<void> {
  const rootPath = toPath(folder.uri);
  if (!rootPath) return;
  const ws: Workspace = {
    rootUri: folder.uri,
    rootPath,
    configs: [],
    lastRun: null,
    marks: createMarks(),
    outputFile: null,
    traces: null,
    versionWarningShown: false,
    discovery: 'pending',
    discoveryAsked: false,
    discoverySource: null,
    fromWorkspaceFolders,
  };
  // Zed 0.218+ starts this server only in trusted worktrees, so its trust stands in for the
  // question; a rootUri fallback was never reported as a worktree (research R2, R3). Only
  // clientInfo and the folder's origin decide, never anything inside the workspace.
  if (editorTrustGate && fromWorkspaceFolders) {
    ws.discovery = 'enabled';
    ws.discoverySource = 'editor-trust';
    reporter.info(
      `playwright: Zed trusts ${rootPath}; test discovery enabled without asking (${clientLabel} starts language servers only in trusted folders)`,
    );
  }
  workspaces.set(rootPath, ws);
  await discoverWorkspace(ws);
}

function removeWorkspace(folder: WorkspaceFolder): void {
  const rootPath = toPath(folder.uri);
  if (!rootPath) return;
  runManagers.get(rootPath)?.cancelActive();
  viewers.closeFor(rootPath);
  browsers.closeFor(rootPath);
  workspaces.delete(rootPath);
  runManagers.delete(rootPath);
  publishedFiles.delete(rootPath);
}

connection.onInitialize((params: InitializeParams): InitializeResult => {
  editorTrustGate = editorHasTrustGate(params.clientInfo);
  clientSupportsConfiguration = params.capabilities.workspace?.configuration === true;
  clientShowsDocuments = params.capabilities.window?.showDocument?.support === true;
  clientRequestsInlayHints = params.capabilities.textDocument?.inlayHint !== undefined;
  if (params.clientInfo) clientLabel = `${params.clientInfo.name} ${params.clientInfo.version ?? ''}`.trim();
  if (params.workspaceFolders) {
    pendingFolders.push(...params.workspaceFolders.map((folder) => ({ folder, fromWorkspaceFolders: true })));
  } else if (params.rootUri) {
    pendingFolders.push({ folder: { uri: params.rootUri, name: 'root' }, fromWorkspaceFolders: false });
  }
  return {
    capabilities: {
      textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental, save: { includeText: false } },
      codeActionProvider: { codeActionKinds: [CODE_ACTION_KIND] },
      codeLensProvider: { resolveProvider: false },
      inlayHintProvider: { resolveProvider: false },
      hoverProvider: true,
      workspaceSymbolProvider: true,
      executeCommandProvider: { commands: ALL_COMMANDS },
      workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
    },
  };
});

connection.onInitialized(() => {
  if (stepReporter.path === null) reporter.log(`playwright: step reporter unavailable (${stepReporter.reason}); step marks and durations are disabled`);
  if (!clientRequestsInlayHints) reporter.log('playwright: client does not request inlay hints; step marks will not be shown');
  loadTracePreference();
  loadBrowserPreference();
  try {
    reporter.log(`playwright: results tab script ${writeLauncher(stateDir())}`);
  } catch (error) {
    reporter.log(`playwright: could not write the results tab script: ${(error as Error).message}`);
  }
  void (async () => {
    await loadSettings();
    for (const { folder, fromWorkspaceFolders } of pendingFolders.splice(0)) await addWorkspace(folder, fromWorkspaceFolders);
  })();
  connection.onDidChangeConfiguration((change) => {
    void applySettings(change.settings);
  });
  try {
    connection.workspace.onDidChangeWorkspaceFolders((event) => {
      for (const folder of event.removed) removeWorkspace(folder);
      void (async () => {
        for (const folder of event.added) await addWorkspace(folder, true);
      })();
    });
  } catch {
    // client does not support workspace folder notifications
  }
});

// ---------------------------------------------------------------------------
// Editor settings (feature 005): the `projects` default
// ---------------------------------------------------------------------------

/** Asks the client for the whole settings object once; clients without support have no default. */
async function loadSettings(): Promise<void> {
  if (!clientSupportsConfiguration) return;
  try {
    const value = (await connection.workspace.getConfiguration()) as unknown;
    await applySettings(value);
  } catch (error) {
    reporter.log(`playwright: could not read the editor settings: ${(error as Error).message}`);
  }
}

/**
 * Applies `{ projects: [...] }` from `workspace/configuration` or `didChangeConfiguration`.
 * Configs whose selection came from the default or from settings are re-resolved; remembered
 * and chosen selections keep.
 */
async function applySettings(value: unknown): Promise<void> {
  applyShowTraceSetting(value);
  applyReuseBrowserSetting(value);
  const raw = value && typeof value === 'object' ? (value as { projects?: unknown }).projects : undefined;
  const parsed = parseProjectsSetting(raw);
  if (parsed.invalid) {
    if (!invalidSettingWarned) reporter.showWarning('Playwright: setting "projects" must be a list of project names');
    invalidSettingWarned = true;
  } else {
    invalidSettingWarned = false;
  }
  const before = JSON.stringify(settingsDefault);
  settingsDefault = parsed.projects;
  if (before === JSON.stringify(settingsDefault)) return;
  reporter.info(`playwright: settings default projects: ${settingsDefault ? settingsDefault.join(', ') : 'none'}`);
  let changed = false;
  for (const ws of workspaces.values()) {
    if (ws.discovery !== 'enabled') continue;
    for (const config of ws.configs) {
      if (!config.supported || config.projects.length === 0) continue;
      if (config.selection.source !== 'default' && config.selection.source !== 'settings') continue;
      const previous = JSON.stringify(config.selection.projects);
      reconcileSelection(config);
      if (previous !== JSON.stringify(config.selection.projects)) changed = true;
    }
  }
  if (changed) await reporter.refreshCodeLenses();
}

// ---------------------------------------------------------------------------
// Feature 008: the "Show trace viewer" preference
// ---------------------------------------------------------------------------

/** Reads the remembered choice once at start-up; the settings may still apply when there is none. */
function loadTracePreference(): void {
  tracePreference = resolveTracePreference(readTracePreference(stateDir()), traceSettingValue);
  logTracePreference();
}

function logTracePreference(): void {
  reporter.info(`playwright: show trace viewer: ${tracePreference.enabled ? 'on' : 'off'} (${tracePreference.source})`);
}

/**
 * Applies `{ showTrace: true|false }` from the editor settings (data-model "Resolution"): a
 * remembered choice always wins; otherwise the setting decides and a default that turns the
 * option on is announced once, because nothing else tells the developer why traces appear.
 */
function applyShowTraceSetting(value: unknown): void {
  const raw = value && typeof value === 'object' ? (value as { showTrace?: unknown }).showTrace : undefined;
  const parsed = parseShowTraceSetting(raw);
  if (parsed.invalid) {
    if (!invalidShowTraceWarned) reporter.showWarning('Playwright: setting "showTrace" must be true or false');
    invalidShowTraceWarned = true;
  } else {
    invalidShowTraceWarned = false;
  }
  if (parsed.value === traceSettingValue) return;
  traceSettingValue = parsed.value;
  if (tracePreference.source === 'remembered') return;
  const before = tracePreference;
  tracePreference = resolveTracePreference(null, traceSettingValue);
  if (before.enabled === tracePreference.enabled && before.source === tracePreference.source) return;
  logTracePreference();
  if (tracePreference.enabled && tracePreference.source === 'settings') reporter.showInfo('Playwright: show trace viewer is on (from settings)');
  if (!tracePreference.enabled) viewers.closeAll();
}

// ---------------------------------------------------------------------------
// Feature 009: the "Show browser" preference
// ---------------------------------------------------------------------------

/** Reads the remembered choice once at start-up; the settings may still apply when there is none. */
function loadBrowserPreference(): void {
  browserPreference = resolveBrowserPreference(readBrowserPreference(stateDir()), browserSettingValue);
  logBrowserPreference();
}

function logBrowserPreference(): void {
  reporter.info(`playwright: show browser: ${browserPreference.enabled ? 'on' : 'off'} (${browserPreference.source})`);
}

/**
 * Stops the browser servers of every workspace without a run in progress (FR-007, research
 * R4); a workspace whose run is in progress is stopped at that run's end by `startRun`.
 */
function stopIdleBrowsers(): void {
  for (const ws of workspaces.values()) {
    if (runManagers.get(ws.rootPath)?.running) continue;
    browsers.closeFor(ws.rootPath);
  }
}

/**
 * Applies `{ reuseBrowser: true|false }` from the editor settings (data-model "Resolution"):
 * a remembered choice wins, a settings value turns the option on or off, and an option
 * turned on from settings is announced once.
 */
function applyReuseBrowserSetting(value: unknown): void {
  const raw = value && typeof value === 'object' ? (value as { reuseBrowser?: unknown }).reuseBrowser : undefined;
  const parsed = parseReuseBrowserSetting(raw);
  if (parsed.invalid) {
    if (!invalidReuseBrowserWarned) reporter.showWarning('Playwright: setting "reuseBrowser" must be true or false');
    invalidReuseBrowserWarned = true;
  } else {
    invalidReuseBrowserWarned = false;
  }
  if (parsed.value === browserSettingValue) return;
  browserSettingValue = parsed.value;
  if (browserPreference.source === 'remembered') return;
  const before = browserPreference;
  browserPreference = resolveBrowserPreference(null, browserSettingValue);
  if (before.enabled === browserPreference.enabled && before.source === browserPreference.source) return;
  logBrowserPreference();
  if (browserPreference.enabled && browserPreference.source === 'settings') reporter.showInfo('Playwright: show browser is on (from settings)');
  if (!browserPreference.enabled) stopIdleBrowsers();
}

// ---------------------------------------------------------------------------
// Document tracking: dirty flag and diagnostics clearing on edit
// ---------------------------------------------------------------------------

documents.onDidOpen((event) => {
  savedVersion.set(event.document.uri, event.document.version);
  dirtyUris.delete(event.document.uri);
  cursors.delete(event.document.uri);
});

documents.onDidChangeContent((event) => {
  const uri = event.document.uri;
  const saved = savedVersion.get(uri);
  if (saved === undefined || event.document.version === saved) return;
  dirtyUris.add(uri);
  const file = toPath(uri);
  if (!file) return;
  // Feature 006: the lines may have moved, so the file's step marks go.
  const marked = workspaceForFile(file);
  if (marked && (marked.marks.active.has(file) || marked.marks.finished.has(file))) {
    clearFile(marked.marks, file);
    reporter.refreshInlayHints();
  }
  if (marked?.results) dropFileResults(marked.results, file);
  for (const [root, files] of publishedFiles) {
    if (files.delete(file)) {
      reporter.clearDiagnosticsForUri(uri);
      if (files.size === 0) publishedFiles.delete(root);
    }
  }
});

documents.onDidSave((event) => {
  const uri = event.document.uri;
  savedVersion.set(uri, event.document.version);
  dirtyUris.delete(uri);
  const file = toPath(uri);
  if (!file) return;
  const ws = workspaceForFile(file);
  if (!ws) return;
  void (async () => {
    let changed = false;
    if (isConfigFile(file) && !ws.configs.some((c) => c.configPath === file)) {
      const added = buildConfig(file);
      if (added) {
        ws.configs.push(added);
        warnUnsupported(ws);
        // Another configuration of the folder stays in use; the new one becomes a choice.
        groupConfigs(ws.configs, readConfigChoices(stateDir()));
        changed = true;
        if (ws.discovery === 'enabled') {
          for (const config of ws.configs) if (isActive(config) && config.rootDir === null) await discoverConfig(config);
        }
      }
    }
    if (ws.discovery !== 'enabled') return;
    for (const config of ws.configs) {
      if (!isActive(config)) continue;
      if (file === config.configPath || isUnderTestDirs(config, file)) {
        await discoverConfig(config);
        changed = true;
      }
    }
    if (changed) await reporter.refreshCodeLenses();
    // Watch: after discovery, so a watched test is found at its new line.
    scheduleWatchRun(ws, file);
  })();
});

documents.onDidClose((event) => {
  savedVersion.delete(event.document.uri);
  dirtyUris.delete(event.document.uri);
  cursors.delete(event.document.uri);
});

// ---------------------------------------------------------------------------
// Affordances: code actions and code lenses
// ---------------------------------------------------------------------------

interface TestFileContext {
  ws: Workspace;
  config: PlaywrightConfig;
  file: string;
}

function testFileContext(uri: string): { ws: Workspace | null; ctx: TestFileContext | null } {
  const file = toPath(uri);
  if (!file) return { ws: null, ctx: null };
  const ws = workspaceForFile(file);
  if (!ws) return { ws: null, ctx: null };
  if (ws.discovery !== 'enabled') return { ws, ctx: null };
  const config = configForFile(ws, file);
  if (!config || !config.tests.some((t) => t.file === file)) return { ws, ctx: null };
  return { ws, ctx: { ws, config, file } };
}

/** Tests of `config` in `file` that run in at least one selected project (feature 005). */
function selectedTests(config: PlaywrightConfig, file: string): DiscoveredTest[] {
  return config.tests.filter((t) => t.file === file && isTestSelected(t, config.selection));
}

/**
 * The config that owns any served document under its directory, when the workspace's discovery
 * is enabled. Used for the project picker, which need not be opened from a test file.
 */
function configForDocument(uri: string): { ws: Workspace; config: PlaywrightConfig } | null {
  const file = toPath(uri);
  if (!file) return null;
  const ws = workspaceForFile(file);
  if (!ws || ws.discovery !== 'enabled') return null;
  const config = configForFile(ws, file);
  return config ? { ws, config } : null;
}

function action(title: string, command: string, args: unknown[]): CodeAction {
  return { title, kind: CODE_ACTION_KIND as CodeActionKind, command: { title, command, arguments: args } };
}

const shorten = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

/** Where the code action menu was opened; the submenus are rebuilt from it. */
interface MenuPosition {
  uri: string;
  line: number;
  character: number;
}

/**
 * Whether "Show trace" has something to show for the test on this 1-based line: a trace of the
 * last run that is not on screen already. A single-test run opens its trace by itself.
 */
function offersTrace(ctx: TestFileContext, line: number): boolean {
  if (!tracePreference.enabled) return false;
  const record = latestTraceFor(ctx.ws.traces?.records ?? [], ctx.file, line);
  return record !== null && !viewers.isShowing(ctx.config.configPath, record.path);
}

/**
 * Every action that applies at a position, in three groups. `main` is the code action menu
 * itself: what is used all day, plus entries that end something in progress. Zed's menu is a flat
 * list of about twelve visible rows that it shares with the editor's tasks, and it has no
 * submenus, so the rarer actions (`more`) and the toggles (`options`) sit behind one entry each
 * and open as a message with buttons.
 */
function menuAt({ uri, line, character }: MenuPosition): { main: CodeAction[]; more: CodeAction[]; options: CodeAction[] } {
  const main: CodeAction[] = [];
  const more: CodeAction[] = [];
  const options: CodeAction[] = [];
  const { ws, ctx } = testFileContext(uri);
  const owner = configForDocument(uri);
  if (ctx) {
    const location = resolveTestLocation(selectedTests(ctx.config, ctx.file), ctx.file, line + 1);
    if (location.kind === 'test') main.push(action('Playwright: Run test at cursor', COMMAND_RUN_AT_CURSOR, [{ uri, line }]));
    else if (location.kind === 'describe') main.push(action('Playwright: Run describe at cursor', COMMAND_RUN_AT_CURSOR, [{ uri, line }]));
    main.push(action('Playwright: Run file', COMMAND_RUN_FILE, [{ uri }]));
    const scope = location.kind === 'file' ? 'in file' : `of ${location.kind} at cursor`;
    more.push(action(`Playwright: Update snapshots ${scope}`, COMMAND_UPDATE_SNAPSHOTS, [{ uri, line }]));
  }
  if (ws?.lastRun) main.push(action('Playwright: Re-run last', COMMAND_RERUN_LAST, [{ uri }]));
  const failedCount = ws?.failed?.targets.length ?? 0;
  if (failedCount > 0) main.push(action(`Playwright: Re-run failed (${failedCount})`, COMMAND_RERUN_FAILED, [{ uri }]));
  if (ctx) {
    const watches = ctx.ws.watches ?? [];
    const mark = (item: WatchItem | null) => (item && watches.some((w) => sameItem(w, item)) ? 'x' : ' ');
    const testItem = watchItemAt(ctx.config, ctx.file, line, 'test');
    // Named, not "at cursor": the list stays open while the cursor moves on.
    if (testItem?.titlePath) options.push(action(`Playwright: [${mark(testItem)}] Watch ${testItem.group ? 'describe ' : ''}"${shorten(testItem.titlePath.at(-1) ?? '')}"`, COMMAND_TOGGLE_WATCH, [{ uri, line, scope: 'test' }]));
    options.push(action(`Playwright: [${mark(watchItemAt(ctx.config, ctx.file, line, 'file'))}] Watch file`, COMMAND_TOGGLE_WATCH, [{ uri, line, scope: 'file' }]));
  }
  if (ws?.watches && ws.watches.length > 0) main.push(action(`Playwright: Stop watching (${ws.watches.length})`, COMMAND_STOP_WATCHING, [{ uri }]));
  // Locators: pick one in the browser (offered under Options, ended from either place), or highlight the one on the cursor's line while a browser is open.
  if (owner) {
    if (picks.has(owner.config.configPath)) main.push(action('Playwright: Cancel pick locator', COMMAND_CANCEL_PICK_LOCATOR, [{ uri }]));
    if (browsers.has(owner.ws.rootPath)) {
      const lineText = documents.get(uri)?.getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } }) ?? '';
      const locator = locatorAt(lineText.replace(/\r?\n$/, ''), character);
      if (locator) main.push(action(`Playwright: Highlight locator ${shorten(locator)}`, COMMAND_HIGHLIGHT_LOCATOR, [{ uri, locator }]));
      if (highlighted.has(owner.config.configPath)) main.push(action('Playwright: Hide locator highlight', COMMAND_HIDE_HIGHLIGHT, [{ uri }]));
    }
  }
  // Feature 006: the run log, opened through window/showDocument.
  if (ws?.lastRun && ws.outputFile && clientShowsDocuments) more.push(action('Playwright: Show last run output', COMMAND_SHOW_LAST_RUN_OUTPUT, [{ uri }]));
  // Features 008 and 009: the trace of the test at the cursor; a run with the browser shown records none, so nothing is offered for it.
  if (ctx) {
    const at = resolveTestLocation(ctx.config.tests.filter((t) => t.file === ctx.file), ctx.file, line + 1);
    if (at.kind === 'test' && at.line !== null && offersTrace(ctx, at.line)) options.push(action('Playwright: Show trace', COMMAND_SHOW_TRACE, [{ uri, line }]));
  }
  if (owner) {
    // Feature 009: offered while the option is on or a server runs.
    if (browserPreference.enabled || browsers.has(owner.ws.rootPath)) more.push(action('Playwright: Close all browsers', COMMAND_CLOSE_ALL_BROWSERS, [{ uri }]));
    options.push(action(`Playwright: [${tracePreference.enabled ? 'x' : ' '}] Show trace viewer`, COMMAND_TOGGLE_TRACE_VIEWER, [{ uri }]));
    options.push(action(`Playwright: [${browserPreference.enabled ? 'x' : ' '}] Show browser`, COMMAND_TOGGLE_SHOW_BROWSER, [{ uri }]));
    const group = alternatives(owner.ws, owner.config);
    if (group.length >= 2) options.push(action(`Playwright: Configuration: ${configLabel(owner.config, group)}…`, COMMAND_SELECT_CONFIG, [{ uri }]));
    // Feature 005: the project picker, one entry per project.
    if (owner.config.projects.length >= 2) {
      for (const name of owner.config.projects) {
        const on = owner.config.selection.projects.includes(name);
        options.push(action(`Playwright: [${on ? 'x' : ' '}] ${name}`, COMMAND_TOGGLE_PROJECT, [{ uri, project: name }]));
      }
      if (!allSelected(owner.config.selection, owner.config.projects)) {
        options.push(action('Playwright: Select all projects', COMMAND_SELECT_ALL_PROJECTS, [{ uri }]));
      }
    }
    if (picks.has(owner.config.configPath)) options.push(action('Playwright: Cancel pick locator', COMMAND_CANCEL_PICK_LOCATOR, [{ uri }]));
    else options.push(action('Playwright: Pick locator', COMMAND_PICK_LOCATOR, [{ uri, line, character }]));
  }
  return { main, more, options };
}

/** The last cursor position per document, as far as the editor tells it. */
const cursors = new Map<string, MenuPosition>();
/** The latest click on a lens: it moves the cursor to the lens, which is no place for a picked locator. */
let lensClick: { uri: string; line: number; at: number } | null = null;
const LENS_CURSOR_MS = 2000;

/**
 * LSP has no cursor event, but Zed asks for code actions 250 ms after every cursor move, so each
 * request tells where the cursor is. The one caused by a click on a lens is ignored.
 */
function reportCursor(position: MenuPosition): void {
  const click = lensClick;
  if (click && click.uri === position.uri && click.line === position.line && Date.now() - click.at < LENS_CURSOR_MS) return;
  cursors.set(position.uri, position);
}

connection.onCodeAction((params) => {
  const uri = params.textDocument.uri;
  const gated = gatedWorkspace(uri);
  if (gated) return [action('Playwright: Enable test discovery', COMMAND_ENABLE_DISCOVERY, [{ uri }])];
  const position: MenuPosition = { uri, line: params.range.start.line, character: params.range.start.character };
  reportCursor(position);
  const { main, more, options } = menuAt(position);
  // A submenu with a single entry would only cost a click.
  if (more.length === 1) main.push(more[0]);
  else if (more.length > 1) main.push(action('Playwright: More…', COMMAND_SHOW_MORE, [position]));
  if (options.length > 0) main.push(action('Playwright: Options…', COMMAND_SHOW_OPTIONS, [position]));
  return main;
});

/** The commands after which the Options list comes back; the others end it. */
const SWITCHES = new Set([COMMAND_TOGGLE_WATCH, COMMAND_TOGGLE_TRACE_VIEWER, COMMAND_TOGGLE_SHOW_BROWSER, COMMAND_TOGGLE_PROJECT, COMMAND_SELECT_ALL_PROJECTS]);

/** Submenus on screen, by kind and configuration, with what they are about. */
const openSubmenus = new Map<string, MenuPosition>();

/**
 * Opens a submenu as a message with one button per entry and runs the chosen one. Built from the
 * state at this moment, so its check marks are right even when Zed shows a cached menu. "Options"
 * comes back with the new marks after every switch, until it is closed: several switches need no
 * second trip through the menu. Picking a locator or showing a trace ends it, as the user goes on in another window.
 *
 * Only one of each kind is on screen: a server cannot take a message back, so while one is open
 * another is not added, and asking for another test's says so. Its buttons keep acting on the
 * position it was built for. Zed
 * answers null when the message is closed (its response channel is dropped with the
 * notification), which makes room for the next one. The answer may take any time, so the caller
 * must not await this.
 */
async function openSubmenu(which: 'more' | 'options', position: MenuPosition): Promise<void> {
  const label = (entry: CodeAction) => entry.title.replace(/^Playwright: /, '');
  let entries = menuAt(position)[which];
  if (entries.length === 0) return notPlaywright(position.uri);
  const key = `${which}:${configForDocument(position.uri)?.config.configPath ?? position.uri}`;
  const open = openSubmenus.get(key);
  if (open) {
    if (open.uri !== position.uri || open.line !== position.line) reporter.showInfo(`Playwright: ${which === 'more' ? 'More' : 'Options'} is already open for another place; close it first`);
    return;
  }
  openSubmenus.set(key, position);
  let last: Command | undefined;
  try {
    while (entries.length > 0) {
      // The list opens from one test, but only "Watch" is about it; the switches count for every run.
      const own = entries.some((entry) => /\] Watch "/.test(entry.title)) ? 'Watch "…" is for this test' : entries.some((entry) => /\] Watch describe "/.test(entry.title)) ? 'Watch describe "…" is for this describe' : null;
      const scope = `Playwright: options for all tests${own ? `; only ${own}` : ''}`;
      const choice = await reporter.ask(which === 'more' ? 'Playwright: more actions' : scope, ...entries.map(label));
      if (!choice) return;
      // Looked up again: when the state changed under an open message, its button would do the opposite.
      const chosen = menuAt(position)[which].find((entry) => label(entry) === choice)?.command;
      if (chosen && (which === 'more' || !SWITCHES.has(chosen.command))) {
        last = chosen;
        break;
      }
      if (chosen) await runCommand(chosen.command, [{ ...chosen.arguments?.[0], quiet: true }]);
      entries = menuAt(position)[which];
    }
  } finally {
    openSubmenus.delete(key);
  }
  // After the message is off the screen: the action may be a long run.
  if (last) await runCommand(last.command, last.arguments);
}

// Every discovered test as a workspace symbol, for the editor's project symbol search.
connection.onWorkspaceSymbol((params) => {
  const configs = [...workspaces.values()].filter((ws) => ws.discovery === 'enabled').flatMap((ws) => ws.configs.filter(isActive));
  return testSymbols(configs, params.query);
});

// The last result of the test whose title line the pointer is on (from any earlier run).
connection.onHover((params) => {
  const { ctx } = testFileContext(params.textDocument.uri);
  const results = ctx?.ws.results;
  if (!ctx || !results) return null;
  const line = params.position.line + 1;
  const records = results.get(resultKey(ctx.file, line));
  if (!records || records.length === 0) return null;
  return { contents: { kind: 'markdown', value: formatHover(records) } };
});

/**
 * The test or describe whose options are unfolded in its lens row; one at a time, so unfolding
 * another folds this one. A lens row is the one place a server can change after showing it:
 * Zed has no way to close or replace a message.
 */
let expandedOptions: WatchItem | null = null;

function toggleOptionsCommand(uri: string, line0: number): void {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const { ctx } = testFileContext(uri);
  if (!ctx) return notPlaywright(uri);
  const item = watchItemAt(ctx.config, ctx.file, line0, 'test');
  const folds = item && expandedOptions && sameItem(item, expandedOptions);
  expandedOptions = folds ? null : item;
}

/** Shows the new marks and entries in the lens rows after anything that may have changed them. */
function refreshLensRows(): void {
  void reporter.refreshCodeLenses();
}

/** Zed does not wrap a lens row, so the entries are shorter here than in the menu. */
const LENS_LABELS: [RegExp, string][] = [
  [/^Playwright: /, ''],
  [/\] Watch file$/, '] watch file'],
  [/\] Show trace viewer$/, '] trace'],
  [/\] Show browser$/, '] browser'],
  [/^Select all projects$/, 'all projects'],
  [/^Configuration: /, 'config: '],
];

/**
 * What stands next to a run lens: the entries about this very test or describe, always visible,
 * then "Options", which unfolds the ones that count for every test. Zed takes some 85 ms to ask
 * for a changed row, so what differs from test to test must not need unfolding.
 */
function optionLenses(uri: string, line0: number, range: CodeLens['range'], ctx: TestFileContext): CodeLens[] {
  const lens = (title: string, command: string, args: object): CodeLens => ({ range, command: { title, command, arguments: [{ uri, ...args, quiet: true, lensLine: line0 }] } });
  const item = watchItemAt(ctx.config, ctx.file, line0, 'test');
  const lenses: CodeLens[] = [];
  if (item) {
    const watched = (ctx.ws.watches ?? []).some((w) => sameItem(w, item));
    lenses.push(lens(`[${watched ? 'x' : ' '}] watch`, COMMAND_TOGGLE_WATCH, { line: line0, scope: 'test' }));
  }
  if (offersTrace(ctx, line0 + 1)) lenses.push(lens('Show trace', COMMAND_SHOW_TRACE, { line: line0 }));
  const unfolded = item !== null && expandedOptions !== null && sameItem(item, expandedOptions);
  lenses.push(lens(unfolded ? '⚙ Options ▾' : '⚙ Options', COMMAND_TOGGLE_OPTIONS, { line: line0 }));
  if (!unfolded) return lenses;
  for (const { title, command } of menuAt({ uri, line: line0, character: 0 }).options) {
    if (!command || command.command === COMMAND_SHOW_TRACE || (command.command === COMMAND_TOGGLE_WATCH && command.arguments?.[0]?.scope === 'test')) continue;
    lenses.push(lens(LENS_LABELS.reduce((text, [pattern, short]) => text.replace(pattern, short), title), command.command, command.arguments?.[0]));
  }
  return lenses;
}

connection.onCodeLens((params) => {
  const uri = params.textDocument.uri;
  const { ctx } = testFileContext(uri);
  if (!ctx) return [];
  const lenses: CodeLens[] = [];
  const testLines = new Set<number>();
  const describeLines = new Set<number>();
  for (const test of selectedTests(ctx.config, ctx.file)) {
    testLines.add(test.line);
    for (const d of test.describeLines) describeLines.add(d);
  }
  const lens = (line: number, title: string): CodeLens => ({
    range: { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } },
    command: { title, command: COMMAND_RUN_AT_CURSOR, arguments: [{ uri, line: line - 1, lensLine: line - 1 }] },
  });
  for (const [line, title] of [...[...describeLines].map((l) => [l, '▶ Run describe'] as const), ...[...testLines].map((l) => [l, '▶ Run test'] as const)]) {
    const run = lens(line, title);
    lenses.push(run, ...optionLenses(uri, line - 1, run.range, ctx));
  }
  lenses.sort((a, b) => a.range.start.line - b.range.start.line);
  return lenses;
});

/**
 * Feature 006: one inlay hint per marked line of the document (contracts/run-feedback.md
 * section 2). Documents outside every workspace, closed documents and files without marks
 * answer an empty list.
 */
connection.languages.inlayHint.on((params): InlayHint[] => {
  const uri = params.textDocument.uri;
  const file = toPath(uri);
  const doc = documents.get(uri);
  if (!file || !doc) return [];
  const ws = workspaceForFile(file);
  if (!ws) return [];
  const lineLengths = doc.getText().split('\n').map((line) => line.replace(/\r$/, '').length);
  return hintsFor(ws.marks, file, lineLengths, params.range).map((hint) => ({
    position: { line: hint.line, character: hint.character },
    label: hint.label,
    paddingLeft: true,
  }));
});

/** Writes the run log, logging instead of failing when the state directory is unusable. */
function writeLog(ws: Workspace, request: RunRequest, result: RunResult | null, finishedAt: string | null): void {
  if (!ws.outputFile) return;
  try {
    writeRunLog(ws.outputFile, formatRunLog(request, result, finishedAt));
  } catch (error) {
    reporter.log(`playwright: run ${request.id} could not write the run log ${ws.outputFile}: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function startRun(ws: Workspace, location: TestLocation, requested: PlaywrightConfig, trigger: RunTrigger, updateSnapshots = false): Promise<void> {
  // A repeated run follows the configuration chosen since, as it follows the selected projects.
  const config = activeConfig(ws, requested);
  const displayFile = path.relative(config.configDir, location.file);
  const target = describeTarget(location, config, trigger);
  const multiProject = config.projects.length >= 2;
  // Count of discovered specs in the target that run in a selected project (feature 005).
  const count = countSelectedTests(config.tests, location, config.selection);
  if (count === 0 && config !== requested) {
    reporter.showWarning(`Playwright: no tests in ${target} with ${configTitle(config)}, the configuration in use now`);
    return;
  }
  if (count === 0 && multiProject) {
    reporter.showWarning(
      `Playwright: no tests in ${target} run in the selected project(s) ${config.selection.projects.join(', ')}; change the selection from the code actions menu.`,
    );
    return;
  }

  const manager = managerFor(ws);
  const uri = pathToFileURL(location.file).toString();
  const dirty = dirtyUris.has(uri);
  const request: RunRequest = {
    id: manager.nextId(),
    location,
    config,
    trigger,
    startedAt: new Date().toISOString(),
    dirty,
    projects: [...config.selection.projects],
    // Feature 009: a shown run never records a trace (research R6).
    trace: tracePreference.enabled && !browserPreference.enabled,
    showBrowser: browserPreference.enabled,
    browserEndpoint: null,
    ...(updateSnapshots ? { updateSnapshots: true } : {}),
  };
  ws.lastRun = request;
  // Feature 006: marks and the run log belong to the newest run only (current run id guard).
  beginMarks(ws.marks, request.id);
  reporter.refreshInlayHints();
  ws.outputFile = runLogFor(ws.rootPath);
  writeLog(ws, request, null, null);
  // The results tab, when one is open, shows this run live and takes the place of its notification.
  const resultsFiles = liveFiles(stateDir(), ws.rootPath);
  const inTab = viewerOpen(resultsFiles);
  takeRerunRequest(resultsFiles); // this run answers it
  watchRerunRequests();
  const projectsNote = multiProject ? ` [${request.projects.join(', ')}]` : '';
  const group = alternatives(ws, config);
  const configNote = group.length >= 2 ? ` (${configLabel(config, group)})` : '';
  const live = new LiveRun(resultsFiles.live, `${target}${configNote}${projectsNote}`, inTab, new Date(request.startedAt), (problem) =>
    reporter.log(`playwright: run ${request.id} could not write ${resultsFiles.live}: ${problem}`),
  );

  if (dirty) reporter.showWarning(`${displayFile} has unsaved changes; running the saved version`);

  // Feature 009: the configuration's kept browser must be listening before the run connects to it.
  if (request.showBrowser) {
    const ensured = await browsers.ensure(config, ws.rootPath);
    if (ws.lastRun?.id !== request.id) return live.end('Cancelled by a newer run.');
    if (!ensured.ok) {
      live.end(`Could not start the browser server: ${ensured.detail}`);
      reporter.log(`playwright: run ${request.id} browser server failed: ${ensured.detail}`);
      const failed: RunResult = { request, status: 'error', counts: emptyCounts(), failures: [], rawOutput: '', command: ensured.command, durationMs: null, traces: [], errorMessage: ensured.detail };
      writeLog(ws, request, failed, new Date().toISOString());
      endRun(ws.marks, request.id);
      reporter.refreshInlayHints();
      reporter.showError(`Playwright could not start the browser server.\nCommand: ${ensured.command}\n${ensured.detail}`);
      return;
    }
    request.browserEndpoint = ensured.wsEndpoint;
    reporter.log(`playwright: run ${request.id} browser server ${ensured.wsEndpoint}`);
    // Both on is reachable only through a settings default (the toggles exclude each other).
    if (tracePreference.enabled) {
      reporter.log(`playwright: run ${request.id} trace recording off (show browser is on)`);
      const key = bothOnKey(browserPreference, tracePreference);
      if (bothOnWarnedKey !== key) {
        bothOnWarnedKey = key;
        reporter.showWarning('Playwright: show browser is on, so runs record no trace; turn it off to use the trace viewer');
      }
    }
  }

  const previouslyPublished = publishedFiles.get(ws.rootPath) ?? new Set<string>();
  reporter.clearDiagnostics(new Set([location.file, ...(location.also ?? []).map((t) => t.file), ...previouslyPublished]));
  publishedFiles.delete(ws.rootPath);

  const progress = await reporter.progressBegin(request.id, count, location.also ? target : displayFile, multiProject ? request.projects : []);
  reporter.log(`playwright: run ${request.id} (${trigger}, ${location.kind}) ${target} projects: ${request.projects.join(', ')}${updateSnapshots ? ' updating snapshots' : ''}`);
  if (stepReporter.path === null) reporter.log(`playwright: run ${request.id} step reporter unavailable (${stepReporter.reason})`);

  // Feature 008: a single-test run with the trace viewer on follows the test in the viewer
  // (live path on testBegin, final trace on testEnd, research R2); a run of several tests opens
  // one trace when it ends.
  const followTrace = request.trace && location.kind === 'test' && !location.also;
  const configName = path.basename(config.configPath);
  let outsideWarned = false;
  let finalShown = false;
  const showTrace = (tracePath: string) => {
    // Turned off while the run was in progress: the run keeps its trace, the viewer stays closed (FR-007).
    if (ws.lastRun?.id !== request.id || !tracePreference.enabled) return;
    if (!isWithin(ws.rootPath, tracePath) && !outsideWarned) {
      outsideWarned = true;
      reporter.showWarning(`Playwright: the trace ${tracePath} is outside ${ws.rootPath}; the viewer cannot read it (set outputDir inside the workspace)`);
    }
    const warning = showOutcomeWarning(viewers.show(config, ws.rootPath, tracePath, true), tracePath);
    if (warning) {
      reporter.log(`playwright: trace viewer ${configName} trace file not found: ${tracePath}`);
      reporter.showWarning(warning);
    }
  };
  // Playwright reports paths with symlinks resolved; map them back to the editor's form.
  const paths = editorPathsFor(config);
  const result = paths.mapResult(await manager.start(request, {
    reporterPath: stepReporter.path,
    onOutput: (chunk) => live.write(chunk),
    color: inTab,
    onStepEvent: (rawEvent) => {
      const event = paths.mapEvent(rawEvent);
      applyEvent(ws.marks, event, request.id);
      reporter.refreshInlayHints();
      if (!followTrace) return;
      if (event.type === 'testBegin' && event.traceLive) showTrace(event.traceLive);
      if (event.type === 'testEnd' && event.trace) {
        finalShown = true;
        showTrace(event.trace);
      }
    },
  }));
  reporter.log(`playwright: run ${request.id} command: ${result.command}\nplaywright: run ${request.id} cwd: ${config.configDir}\n${result.rawOutput.trimEnd()}`);
  endRun(ws.marks, request.id);
  reporter.refreshInlayHints();
  if (ws.lastRun?.id === request.id) {
    writeLog(ws, request, result, new Date().toISOString());
    reporter.log(`playwright: run ${request.id} output written to ${ws.outputFile}`);
    if (!clientShowsDocuments) reporter.log(`playwright: run ${request.id} output not offered (client has no showDocument support)`);
    // Feature 008: the run's traces, for "Show trace" at the cursor; a followed run that
    // produced none says so, and one without a step reporter shows its final trace here.
    ws.traces = { runId: request.id, records: result.traces };
    // Per-test results for the hover over a test's title line.
    if (result.results && result.results.length > 0) mergeResults((ws.results ??= new Map()), result.results, new Date().toISOString());
    // The failing tests of the newest finished run, for "Re-run failed".
    ws.failed = { config, targets: result.status === 'error' ? [] : failedTargets(result.failures) };
    if (request.trace && tracePreference.enabled && (result.status === 'passed' || result.status === 'failed')) {
      const trace = traceToOpen(result.traces, result.failures);
      if (!trace) reporter.showWarning(`Playwright: no trace recorded for ${target} in this run`);
      else if (!finalShown) showTrace(trace.path);
    }
  } else {
    reporter.log(`playwright: run ${request.id} superseded, output not written`);
  }
  // Feature 009: turned off while this shown run was in progress (FR-007).
  if (request.showBrowser && !browserPreference.enabled && !managerFor(ws).running) browsers.closeFor(ws.rootPath);

  live.end(result.status === 'cancelled' ? 'Cancelled by a newer run.' : result.status === 'error' ? `Playwright could not run ${target}: ${(result.errorMessage ?? 'unknown error').split('\n')[0]}` : undefined);
  const shownInTab = inTab && viewerOpen(resultsFiles);
  switch (result.status) {
    case 'cancelled':
      reporter.progressEnd(request.id, progress, 'cancelled');
      if (!shownInTab) reporter.showWarning(`Playwright run of ${target} was cancelled by a newer run`);
      return;
    case 'error':
      reporter.progressEnd(request.id, progress, 'error');
      reporter.showError(`Playwright could not run ${target}.\nCommand: ${result.command}\n${result.errorMessage ?? 'unknown error'}`);
      return;
    case 'passed':
      reporter.progressEnd(request.id, progress, summarize(result.counts, result.durationMs));
      if (!shownInTab) reporter.showInfo(`Playwright: ${summarize(result.counts, result.durationMs)}`);
      return;
    case 'failed': {
      reporter.progressEnd(request.id, progress, summarize(result.counts, result.durationMs));
      const first = result.failures[0];
      if (!shownInTab) reporter.showError(`Playwright: ${summarize(result.counts, result.durationMs)}${first ? `\n${failureLabel(first)}: ${first.fullMessage}` : ''}`);
      const files = reporter.publishFailures(result.failures);
      if (files.length > 0) publishedFiles.set(ws.rootPath, new Set(files));
      return;
    }
    default:
      return;
  }
}

/**
 * Explains why a run cannot happen: the file is not a discovered test file of a supported config,
 * the config's Playwright is below v1.38, or no Playwright exists for the file at all.
 */
function notPlaywright(uri: string): void {
  const file = toPath(uri) ?? uri;
  const ws = toPath(uri) ? workspaceForFile(file) : null;
  const supported = ws ? configForFile(ws, file) : null;
  if (ws && supported) {
    const other = alternatives(ws, supported).length >= 2 ? ', or choose another configuration under "Options…" in the code actions menu' : '';
    reporter.showWarning(
      `Playwright: ${path.basename(file)} is not a test file of ${path.basename(supported.configPath)}; run from a file that Playwright lists for that configuration${other}.`,
    );
    return;
  }
  const unsupported = ws?.configs.find((c) => !c.supported && isWithin(c.configDir, file));
  if (unsupported) {
    reporter.showWarning(
      `Playwright ${formatVersion(unsupported.playwrightVersion)} found; v1.38 or newer is required. Test running is disabled.`,
    );
    return;
  }
  reporter.showWarning(`Playwright was not found in the workspace for ${path.basename(file)}; install @playwright/test (v1.38 or newer) and add a playwright.config file.`);
}

async function runAtCursor(uri: string, line0: number): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const { ctx } = testFileContext(uri);
  if (!ctx) return notPlaywright(uri);
  const location = resolveTestLocation(selectedTests(ctx.config, ctx.file), ctx.file, line0 + 1);
  await startRun(ctx.ws, location, ctx.config, 'cursor');
}

// ---------------------------------------------------------------------------
// Watch: saving re-runs watched files and tests
// ---------------------------------------------------------------------------

const WATCH_DEBOUNCE_MS = 300;
const watchTimers = new Map<Workspace, { timer: NodeJS.Timeout; files: Set<string> }>();

/** The watch item for the test or describe at the cursor (scope `test`, null outside both) or for the file. */
function watchItemAt(config: PlaywrightConfig, file: string, line0: number, scope: 'test' | 'file'): WatchItem | null {
  if (scope === 'file') return { configPath: config.configPath, file, titlePath: null };
  const location = resolveTestLocation(selectedTests(config, file), file, line0 + 1);
  if (location.kind === 'describe') {
    const inside = selectedTests(config, file).find((t) => t.describeLines.includes(location.line as number));
    return inside ? { configPath: config.configPath, file, titlePath: inside.titlePath.slice(0, inside.describeLines.indexOf(location.line as number) + 1), group: true } : null;
  }
  if (location.kind !== 'test') return null;
  const test = config.tests.find((t) => t.file === file && t.line === location.line);
  return test ? { configPath: config.configPath, file, titlePath: test.titlePath } : null;
}

async function toggleWatchCommand(uri: string, line0: number, scope: 'test' | 'file', quiet = false): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const { ctx } = testFileContext(uri);
  if (!ctx) return notPlaywright(uri);
  const item = watchItemAt(ctx.config, ctx.file, line0, scope);
  if (!item) {
    reporter.showWarning('Playwright: no test or describe at the cursor to watch');
    return;
  }
  const watches = (ctx.ws.watches ??= []);
  const on = toggleItem(watches, item);
  const label = describeItem(item, ctx.config);
  reporter.log(`playwright: ${on ? 'watching' : 'stopped watching'} ${label} (${watches.length} watched)`);
  // Zed caches the code action menu per cursor position, so the new state is confirmed here.
  if (!quiet) reporter.showInfo(on ? `Playwright: watching ${label}; saving a file re-runs it` : `Playwright: stopped watching ${label}`);
}

function stopWatchingCommand(uri?: string): void {
  const file = uri ? toPath(uri) : null;
  const targets = file ? [workspaceForFile(file)].filter((w): w is Workspace => w !== null) : [...workspaces.values()];
  let count = 0;
  for (const ws of targets) {
    count += ws.watches?.length ?? 0;
    ws.watches = [];
    const pending = watchTimers.get(ws);
    if (pending) clearTimeout(pending.timer);
    watchTimers.delete(ws);
  }
  reporter.log(`playwright: stopped watching ${count} item(s)`);
  reporter.showInfo(count > 0 ? `Playwright: stopped watching ${count} item(s)` : 'Playwright: nothing is watched');
}

/** Collects saves for a moment, so a "save all" starts one run, then runs what they trigger. */
function scheduleWatchRun(ws: Workspace, savedFile: string): void {
  if (!ws.watches || ws.watches.length === 0) return;
  const pending = watchTimers.get(ws);
  if (pending) clearTimeout(pending.timer);
  const files = pending?.files ?? new Set<string>();
  files.add(savedFile);
  const timer = setTimeout(() => {
    watchTimers.delete(ws);
    void runWatched(ws, files);
  }, WATCH_DEBOUNCE_MS);
  watchTimers.set(ws, { timer, files });
}

async function runWatched(ws: Workspace, savedFiles: Set<string>): Promise<void> {
  const watches = ws.watches ?? [];
  for (const config of ws.configs) {
    if (!isActive(config)) continue;
    const items: WatchItem[] = [];
    for (const saved of savedFiles) {
      for (const item of triggeredItems(watches, config, saved)) if (!items.some((i) => sameItem(i, item))) items.push(item);
    }
    if (items.length === 0) continue;
    const { targets, missing } = resolveTargets(items, config);
    if (missing.length > 0) {
      ws.watches = watches.filter((w) => !missing.some((m) => sameItem(m, w)));
      const names = missing.map((m) => describeItem(m, config)).join(', ');
      reporter.log(`playwright: stopped watching ${names}: no such test after the last discovery`);
      reporter.showWarning(`Playwright: stopped watching ${names}; the test is gone`);
    }
    if (targets.length === 0) continue;
    reporter.log(`playwright: watch run for ${[...savedFiles].map((f) => path.relative(ws.rootPath, f)).join(', ')}`);
    await startRun(ws, locationForTargets(targets), config, 'watch');
  }
  refreshLensRows();
}

// ---------------------------------------------------------------------------
// Locators: pick in the browser and highlight, through the debug controller
// ---------------------------------------------------------------------------

/** Open pick sessions per configuration: the controller connection and where to insert the result. */
const picks = new Map<string, { client: DebugControllerClient; uri: string; line: number; character: number }>();
/** Configurations whose browser currently shows a locator highlight. */
const highlighted = new Set<string>();

/** The configuration's kept browser server (feature 009), started when needed; null after an error was shown. */
async function browserEndpointFor(config: PlaywrightConfig, rootPath: string): Promise<string | null> {
  const ensured = await browsers.ensure(config, rootPath);
  if (ensured.ok) return ensured.wsEndpoint;
  reporter.log(`playwright: browser server failed: ${ensured.detail}`);
  reporter.showError(`Playwright could not start the browser server.\nCommand: ${ensured.command}\n${ensured.detail}`);
  return null;
}

async function pickLocatorCommand(uri: string, line: number, character: number): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  const { config, ws } = owner;
  picks.get(config.configPath)?.client.close();
  const endpoint = await browserEndpointFor(config, ws.rootPath);
  if (!endpoint) return;
  let client: DebugControllerClient;
  try {
    client = await DebugControllerClient.connect(endpoint, {
      onInspect: (event) => void finishPick(config, event.locator),
      onClose: () => {
        if (picks.get(config.configPath)?.client === client) picks.delete(config.configPath);
      },
    });
    picks.set(config.configPath, { client, uri, line, character });
    await client.setMode('inspecting');
  } catch (error) {
    picks.get(config.configPath)?.client.close();
    picks.delete(config.configPath);
    reporter.log(`playwright: pick locator failed: ${(error as Error).message}`);
    reporter.showError(`Playwright: could not start picking a locator: ${(error as Error).message}`);
    return;
  }
  reporter.log(`playwright: picking a locator in the browser of ${path.basename(config.configPath)} (${endpoint})`);
  reporter.showInfo('Playwright: click an element in the browser to pick its locator');
}

/** Where a picked locator goes: the cursor as it is now, so it can still be placed after picking. */
function insertPosition(pick: { uri: string; line: number; character: number }): MenuPosition {
  const { line, character } = cursors.get(pick.uri) ?? pick;
  return { uri: pick.uri, line, character };
}

async function finishPick(config: PlaywrightConfig, locator: string): Promise<void> {
  const pick = picks.get(config.configPath);
  if (!pick) return;
  picks.delete(config.configPath);
  await pick.client.setMode('none').catch(() => undefined);
  pick.client.close();
  reporter.log(`playwright: picked locator ${locator}`);
  refreshLensRows();
  // Zed renders messages as Markdown and turns plain quotes into typographic ones; a code span keeps the locator as it is.
  const choice = await reporter.ask(`Playwright: picked \`${locator}\``, 'Insert at cursor');
  if (choice !== 'Insert at cursor') return;
  const { line, character } = insertPosition(pick);
  const inserted = await reporter.insertText(pick.uri, line, character, locator);
  if (!inserted) reporter.showWarning(`Playwright: could not insert the locator; it is \`${locator}\``);
}

async function cancelPickCommand(uri: string): Promise<void> {
  const owner = configForDocument(uri);
  const pick = owner ? picks.get(owner.config.configPath) : undefined;
  if (!owner || !pick) {
    reporter.showInfo('Playwright: no locator pick in progress');
    return;
  }
  picks.delete(owner.config.configPath);
  await pick.client.setMode('none').catch(() => undefined);
  pick.client.close();
  reporter.log('playwright: locator pick cancelled');
  reporter.showInfo('Playwright: locator pick cancelled');
}

/** Runs one call on a short-lived controller connection to the configuration's running browser server. */
async function withController(uri: string, what: string, act: (client: DebugControllerClient, config: PlaywrightConfig) => Promise<unknown>): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  const endpoint = browsers.list(owner.ws.rootPath).find((b) => b.configPath === owner.config.configPath && b.state === 'ready')?.wsEndpoint;
  if (!endpoint) {
    reporter.showInfo('Playwright: no browser is open; turn on "Show browser" and run a test, or pick a locator');
    return;
  }
  let client: DebugControllerClient | null = null;
  try {
    client = await DebugControllerClient.connect(endpoint);
    await act(client, owner.config);
  } catch (error) {
    reporter.log(`playwright: ${what} failed: ${(error as Error).message}`);
    reporter.showWarning(`Playwright: could not ${what}: ${(error as Error).message.split('\n')[0]}`);
  } finally {
    client?.close();
  }
}

function highlightLocatorCommand(uri: string, locator: string): Promise<void> {
  return withController(uri, 'highlight the locator', async (client, config) => {
    await client.highlight(locator);
    highlighted.add(config.configPath);
    reporter.log(`playwright: highlighted ${locator}`);
  });
}

function hideHighlightCommand(uri: string): Promise<void> {
  return withController(uri, 'hide the highlight', async (client, config) => {
    await client.hideHighlight();
    highlighted.delete(config.configPath);
  });
}

/** Runs what the cursor points at (test, describe or file) with `--update-snapshots`. */
async function updateSnapshots(uri: string, line0: number): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const { ctx } = testFileContext(uri);
  if (!ctx) return notPlaywright(uri);
  const location = resolveTestLocation(selectedTests(ctx.config, ctx.file), ctx.file, line0 + 1);
  await startRun(ctx.ws, location, ctx.config, 'cursor', true);
}

async function runFile(uri: string): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const { ctx } = testFileContext(uri);
  if (!ctx) return notPlaywright(uri);
  await startRun(ctx.ws, { kind: 'file', file: ctx.file, line: null }, ctx.config, 'file');
}

/** The document's workspace when it has a run, else the workspace with the most recent run. */
function workspaceWithLatestRun(uri?: string): Workspace | null {
  let ws: Workspace | null = null;
  const file = uri ? toPath(uri) : null;
  if (file) ws = workspaceForFile(file);
  if (!ws?.lastRun) {
    ws = null;
    for (const candidate of workspaces.values()) {
      if (candidate.lastRun && (!ws || candidate.lastRun.startedAt > (ws.lastRun as RunRequest).startedAt)) ws = candidate;
    }
  }
  return ws;
}

/** Feature 006: opens the latest run's log through `window/showDocument`. */
async function showLastRunOutput(uri?: string): Promise<void> {
  const ws = workspaceWithLatestRun(uri);
  if (!ws?.lastRun || !ws.outputFile) {
    reporter.showInfo('Playwright: no run output yet');
    return;
  }
  const opened = await reporter.showDocument(pathToFileURL(ws.outputFile).toString());
  if (!opened) reporter.showWarning(`Playwright: could not open the run output; it is at ${ws.outputFile}`);
}

/** Feature 008: flips "Show trace viewer", remembers it, confirms it (Zed caches the menu) and closes the viewers when off. */
async function toggleTraceViewerCommand(uri: string, quiet = false): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  if (!configForDocument(uri)) return notPlaywright(uri);
  const enabled = !tracePreference.enabled;
  const now = new Date();
  tracePreference = { enabled, source: 'remembered', updatedAt: now.toISOString() };
  try {
    writeTracePreference(stateDir(), enabled, now);
  } catch (error) {
    reporter.log(`playwright: could not remember the trace viewer choice in ${stateDir()}: ${(error as Error).message}`);
  }
  logTracePreference();
  // Feature 009: the two options exclude each other both ways (owner decision, research R6):
  // turning the viewer on turns "Show browser" off and closes the kept browsers.
  if (enabled && browserPreference.enabled) {
    browserPreference = { enabled: false, source: 'remembered', updatedAt: now.toISOString() };
    try {
      writeBrowserPreference(stateDir(), false, now);
    } catch (error) {
      reporter.log(`playwright: could not remember the show browser choice in ${stateDir()}: ${(error as Error).message}`);
    }
    logBrowserPreference();
    stopIdleBrowsers();
    reporter.showInfo('Playwright: show trace viewer is on; show browser turned off (browsers closed)');
    return;
  }
  if (!quiet) reporter.showInfo(`Playwright: show trace viewer is ${enabled ? 'on' : 'off'}`);
  if (!enabled) viewers.closeAll();
}

/**
 * Feature 009: flips "Show browser", remembers it, confirms it (Zed caches the menu); turning it
 * on turns the trace viewer off as upstream does; turning it off stops the idle servers.
 */
async function toggleShowBrowserCommand(uri: string, quiet = false): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  if (!configForDocument(uri)) return notPlaywright(uri);
  const enabled = !browserPreference.enabled;
  const now = new Date();
  browserPreference = { enabled, source: 'remembered', updatedAt: now.toISOString() };
  try {
    writeBrowserPreference(stateDir(), enabled, now);
  } catch (error) {
    reporter.log(`playwright: could not remember the show browser choice in ${stateDir()}: ${(error as Error).message}`);
  }
  logBrowserPreference();
  if (enabled && tracePreference.enabled) {
    tracePreference = { enabled: false, source: 'remembered', updatedAt: now.toISOString() };
    try {
      writeTracePreference(stateDir(), false, now);
    } catch (error) {
      reporter.log(`playwright: could not remember the trace viewer choice in ${stateDir()}: ${(error as Error).message}`);
    }
    logTracePreference();
    viewers.closeAll();
    reporter.showInfo('Playwright: show browser is on; show trace viewer turned off (no traces while the browser is shown)');
    return;
  }
  if (!quiet) reporter.showInfo(`Playwright: show browser is ${enabled ? 'on' : 'off'}`);
  if (!enabled) stopIdleBrowsers();
}

/** Feature 009: stops the workspace's browser servers without changing the option; refused during a run. */
async function closeAllBrowsersCommand(uri: string): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  if (managerFor(owner.ws).running) {
    reporter.showWarning('Playwright: cannot close browsers while tests are running');
    return;
  }
  if (!browsers.has(owner.ws.rootPath)) {
    reporter.showInfo('Playwright: no browsers to close');
    return;
  }
  browsers.closeFor(owner.ws.rootPath);
  reporter.showInfo('Playwright: browsers closed');
}

/** Feature 008: shows the latest trace of the test at the cursor from the last run (contract section 2). */
async function showTraceCommand(uri: string, line0: number): Promise<void> {
  if (!tracePreference.enabled) {
    reporter.showWarning('Playwright: turn on "Show trace viewer" first; the last run recorded no traces');
    return;
  }
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const { ctx } = testFileContext(uri);
  if (!ctx) return notPlaywright(uri);
  const inFile = ctx.config.tests.filter((t) => t.file === ctx.file);
  const location = resolveTestLocation(inFile, ctx.file, line0 + 1);
  if (location.kind !== 'test' || location.line === null) {
    reporter.showWarning('Playwright: put the cursor inside a test to show its trace');
    return;
  }
  const line = location.line;
  const record = latestTraceFor(ctx.ws.traces?.records ?? [], ctx.file, line);
  if (!record) {
    const titles = inFile.filter((t) => t.line === line).map((t) => t.title);
    reporter.showWarning(`Playwright: no trace for ${titles.join(', ') || `${path.basename(ctx.file)}:${line}`} in the last run`);
    return;
  }
  const warning = showOutcomeWarning(viewers.show(ctx.config, ctx.ws.rootPath, record.path), record.path);
  if (warning) reporter.showWarning(warning);
}

/** Runs the tests that failed in the newest finished run of the document's workspace, together. */
async function rerunFailed(uri?: string): Promise<void> {
  const gated = uri ? gatedWorkspace(uri) : null;
  if (gated) return refuseNotEnabled(gated);
  const ws = workspaceWithLatestRun(uri);
  const failed = ws?.failed;
  if (!ws || !failed || failed.targets.length === 0) {
    reporter.showInfo('Playwright: no failed tests in the last run');
    return;
  }
  await startRun(ws, locationForTargets(failed.targets), failed.config, 'failed');
}

const RERUN_POLL_MS = 300;
let rerunTimer: NodeJS.Timeout | null = null;

/** "Rerun task" on the results tab repeats the workspace's last run; watched from the first run on. */
function watchRerunRequests(): void {
  rerunTimer ??= setInterval(() => {
    for (const ws of workspaces.values()) {
      if (!ws.lastRun || !takeRerunRequest(liveFiles(stateDir(), ws.rootPath))) continue;
      reporter.log('playwright: re-run requested from the results tab');
      const { location, config } = ws.lastRun;
      startRun(ws, location, config, 'rerun')
        .catch((error) => reporter.showError(`Playwright: ${(error as Error).message}`))
        .finally(refreshLensRows);
    }
  }, RERUN_POLL_MS).unref();
}

async function rerunLast(uri?: string): Promise<void> {
  const gated = uri ? gatedWorkspace(uri) : null;
  if (gated) return refuseNotEnabled(gated);
  const ws = workspaceWithLatestRun(uri);
  if (!ws?.lastRun) {
    reporter.showInfo('Nothing to re-run yet');
    return;
  }
  const { location, config } = ws.lastRun;
  await startRun(ws, location, config, 'rerun');
}

/**
 * Feature 005: applies a new selection, logs it, remembers it, refreshes lenses and confirms
 * the new state in a notification. The notification matters in Zed: its code action menu is
 * cached per cursor position and refetched only when the cursor moves or the buffer changes
 * (`crates/editor/src/code_actions.rs`), so reopening the menu at the same spot still shows
 * the check marks from before the toggle.
 */
/** `quiet` (here and in the toggles): no confirmation, the reopened Options list shows the new state. */
async function applySelectionChange(config: PlaywrightConfig, selection: ProjectSelection, quiet: boolean): Promise<void> {
  config.selection = selection;
  logSelection(config);
  persistSelection(config);
  if (!quiet) reporter.showInfo(`Playwright: projects for ${path.basename(config.configPath)}: ${selection.projects.join(', ')}`);
  await reporter.refreshCodeLenses();
}

async function toggleProjectCommand(uri: string, project: string, quiet = false): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  const result = toggleProject(owner.config.selection, owner.config.projects, project);
  if (!result.ok) {
    reporter.showWarning(
      result.refusal === 'last'
        ? 'Playwright: at least one project must stay selected'
        : `Playwright: ${project} is not a project of ${path.basename(owner.config.configPath)}`,
    );
    return;
  }
  await applySelectionChange(owner.config, result.selection, quiet);
}

async function selectAllProjectsCommand(uri: string, quiet = false): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  await applySelectionChange(owner.config, selectAll(owner.config.projects), quiet);
}

/**
 * Asks which configuration of the group is in use, one button per configuration. Like the
 * submenus, only one such message is on screen, and the caller must not await the answer.
 */
async function chooseConfig(uri: string): Promise<void> {
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  const { ws, config } = owner;
  const group = alternatives(ws, config);
  if (group.length < 2) return reporter.showInfo(`Playwright: ${configTitle(config)} is the only configuration here`);
  const key = `config:${groupDirOf(config)}`;
  if (openSubmenus.has(key)) return reporter.showInfo('Playwright: the list of configurations is already open');
  openSubmenus.set(key, { uri, line: 0, character: 0 });
  let choice: string | null;
  const label = (c: PlaywrightConfig) => `[${c === config ? 'x' : ' '}] ${configTitle(c)}`;
  try {
    const folder = path.relative(ws.rootPath, groupDirOf(config)).split(path.sep).join('/') || path.basename(ws.rootPath);
    choice = await reporter.ask(`Playwright: configuration for the tests of ${folder}`, ...group.map(label));
  } finally {
    openSubmenus.delete(key);
  }
  const target = group.find((c) => label(c) === choice);
  if (target) await switchConfig(ws, target);
}

/**
 * Puts another configuration of the group in use. Its tests are discovered first: when it does
 * not load (a missing environment variable, say), the current one simply stays.
 */
async function switchConfig(ws: Workspace, target: PlaywrightConfig): Promise<void> {
  if (isActive(target)) return;
  const title = configTitle(target);
  reporter.log(`playwright: loading ${target.configPath}`);
  const error = await runList(target);
  if (!isCurrent(ws)) return;
  const previous = activeConfig(ws, target);
  if (error) {
    reporter.log(`playwright: test discovery failed for ${target.configPath}\n${error}`);
    // The first line is the command.
    const reason = stripAnsi(error).split('\n').slice(1).find((line) => line.trim() !== '')?.trim() ?? 'unknown error';
    reporter.showError(`Playwright: could not load ${title}, ${configTitle(previous)} stays in use: ${reason}`);
    return;
  }
  if (previous === target) return;
  reconcileSelection(target);
  previous.active = false;
  target.active = true;
  try {
    writeConfigChoice(stateDir(), groupDirOf(target), target.configPath);
  } catch (failure) {
    reporter.log(`playwright: could not remember the configuration in ${stateDir()}: ${(failure as Error).message}`);
  }
  // What belongs to a test rather than to the configuration moves along.
  if (expandedOptions?.configPath === previous.configPath) expandedOptions = { ...expandedOptions, configPath: target.configPath };
  const isListed = (w: WatchItem) => (w.titlePath === null ? target.tests.some((t) => t.file === w.file) : resolveTargets([w], target).missing.length === 0);
  const moved = (ws.watches ?? []).map((w) => (w.configPath === previous.configPath ? { ...w, configPath: target.configPath } : w));
  const gone = moved.filter((w) => w.configPath === target.configPath && !isListed(w));
  ws.watches = moved.filter((w) => !gone.includes(w));
  ws.results?.clear(); // the hover does not say which configuration a result is from
  const pick = picks.get(previous.configPath);
  if (pick) {
    picks.delete(previous.configPath);
    await pick.client.setMode('none').catch(() => undefined);
    pick.client.close();
  }
  reporter.info(`playwright: discovered ${target.tests.length} test(s) via ${target.configPath}, now in use instead of ${previous.configPath}`);
  const dropped = gone.length > 0 ? `; stopped watching ${gone.map((w) => describeItem(w, target)).join(', ')}, which it does not list` : '';
  reporter.showInfo(`Playwright: using ${title}, ${target.tests.length} test(s)${dropped}`);
  refreshLensRows();
}

async function selectConfigCommand(uri: string, title?: string): Promise<void> {
  const gated = gatedWorkspace(uri);
  if (gated) return refuseNotEnabled(gated);
  if (title === undefined) {
    void chooseConfig(uri).catch((error) => reporter.showError(`Playwright: ${(error as Error).message}`));
    return;
  }
  const owner = configForDocument(uri);
  if (!owner) return notPlaywright(uri);
  const target = alternatives(owner.ws, owner.config).find((c) => configTitle(c) === title);
  if (target) await switchConfig(owner.ws, target);
  else reporter.showWarning(`Playwright: ${title} is not a configuration of ${path.basename(groupDirOf(owner.config))}`);
}

async function runCommand(command: string, args: unknown[] | undefined): Promise<void> {
  const arg = (args?.[0] ?? {}) as { uri?: string; line?: number; character?: number; project?: string; scope?: string; locator?: string; config?: string; quiet?: boolean; lensLine?: number };
  if (typeof arg.uri === 'string' && typeof arg.lensLine === 'number') lensClick = { uri: arg.uri, line: arg.lensLine, at: Date.now() };
  try {
    switch (command) {
      case COMMAND_RUN_AT_CURSOR:
        if (typeof arg.uri === 'string' && typeof arg.line === 'number') await runAtCursor(arg.uri, arg.line);
        else reporter.showError('Playwright: run at cursor needs a document and a line');
        break;
      case COMMAND_RUN_FILE:
        if (typeof arg.uri === 'string') await runFile(arg.uri);
        else reporter.showError('Playwright: run file needs a document');
        break;
      case COMMAND_RERUN_LAST:
        await rerunLast(arg.uri);
        break;
      case COMMAND_RERUN_FAILED:
        await rerunFailed(arg.uri);
        break;
      case COMMAND_TOGGLE_WATCH:
        if (typeof arg.uri === 'string' && typeof arg.line === 'number') await toggleWatchCommand(arg.uri, arg.line, arg.scope === 'file' ? 'file' : 'test', arg.quiet);
        else reporter.showError('Playwright: watch needs a document and a line');
        break;
      case COMMAND_STOP_WATCHING:
        stopWatchingCommand(arg.uri);
        break;
      case COMMAND_TOGGLE_OPTIONS:
        if (typeof arg.uri === 'string' && typeof arg.line === 'number') toggleOptionsCommand(arg.uri, arg.line);
        else reporter.showError('Playwright: options need a document and a line');
        break;
      case COMMAND_SHOW_MORE:
      case COMMAND_SHOW_OPTIONS: {
        if (typeof arg.uri !== 'string') {
          reporter.showError('Playwright: this menu needs a document');
          break;
        }
        const gated = gatedWorkspace(arg.uri);
        if (gated) refuseNotEnabled(gated);
        else {
          const position: MenuPosition = { uri: arg.uri, line: arg.line ?? 0, character: arg.character ?? 0 };
          void openSubmenu(command === COMMAND_SHOW_MORE ? 'more' : 'options', position);
        }
        break;
      }
      case COMMAND_PICK_LOCATOR:
        if (typeof arg.uri === 'string') await pickLocatorCommand(arg.uri, arg.line ?? 0, arg.character ?? 0);
        else reporter.showError('Playwright: pick locator needs a document');
        break;
      case COMMAND_CANCEL_PICK_LOCATOR:
        if (typeof arg.uri === 'string') await cancelPickCommand(arg.uri);
        break;
      case COMMAND_HIGHLIGHT_LOCATOR:
        if (typeof arg.uri === 'string' && typeof arg.locator === 'string') await highlightLocatorCommand(arg.uri, arg.locator);
        else reporter.showError('Playwright: highlight locator needs a document and a locator');
        break;
      case COMMAND_HIDE_HIGHLIGHT:
        if (typeof arg.uri === 'string') await hideHighlightCommand(arg.uri);
        break;
      case COMMAND_UPDATE_SNAPSHOTS:
        if (typeof arg.uri === 'string' && typeof arg.line === 'number') await updateSnapshots(arg.uri, arg.line);
        else reporter.showError('Playwright: update snapshots needs a document and a line');
        break;
      case COMMAND_SHOW_LAST_RUN_OUTPUT:
        await showLastRunOutput(arg.uri);
        break;
      case COMMAND_TOGGLE_TRACE_VIEWER:
        if (typeof arg.uri === 'string') await toggleTraceViewerCommand(arg.uri, arg.quiet);
        else reporter.showError('Playwright: toggle trace viewer needs a document');
        break;
      case COMMAND_SHOW_TRACE:
        if (typeof arg.uri === 'string' && typeof arg.line === 'number') await showTraceCommand(arg.uri, arg.line);
        else reporter.showError('Playwright: show trace needs a document and a line');
        break;
      case COMMAND_TOGGLE_SHOW_BROWSER:
        if (typeof arg.uri === 'string') await toggleShowBrowserCommand(arg.uri, arg.quiet);
        else reporter.showError('Playwright: toggle show browser needs a document');
        break;
      case COMMAND_CLOSE_ALL_BROWSERS:
        if (typeof arg.uri === 'string') await closeAllBrowsersCommand(arg.uri);
        else reporter.showError('Playwright: close all browsers needs a document');
        break;
      case COMMAND_TOGGLE_PROJECT:
        if (typeof arg.uri === 'string' && typeof arg.project === 'string') await toggleProjectCommand(arg.uri, arg.project, arg.quiet);
        else reporter.showError('Playwright: toggle project needs a document and a project name');
        break;
      case COMMAND_SELECT_ALL_PROJECTS:
        if (typeof arg.uri === 'string') await selectAllProjectsCommand(arg.uri, arg.quiet);
        else reporter.showError('Playwright: select all projects needs a document');
        break;
      case COMMAND_SELECT_CONFIG:
        if (typeof arg.uri === 'string') await selectConfigCommand(arg.uri, arg.config);
        else reporter.showError('Playwright: choosing a configuration needs a document');
        break;
      case COMMAND_ENABLE_DISCOVERY: {
        const file = typeof arg.uri === 'string' ? toPath(arg.uri) : null;
        const ws = file ? workspaceForFile(file) : null;
        if (!ws) reporter.showWarning(`Playwright was not found in the workspace for ${file ? path.basename(file) : 'this document'}`);
        else await enableDiscovery(ws);
        break;
      }
      default:
        break;
    }
  } catch (error) {
    reporter.showError(`Playwright command ${command} failed: ${(error as Error).message}`);
  }
  refreshLensRows();
}

connection.onExecuteCommand(async (params) => {
  await runCommand(params.command, params.arguments);
  return null;
});

/** Debug request used by tests: the entries behind "More…" and "Options…" at a position. */
connection.onRequest('playwright/submenus', (position: MenuPosition) => {
  if (gatedWorkspace(position.uri)) return [];
  const { more, options } = menuAt(position);
  return [...more, ...options];
});

/** Debug request used by tests and troubleshooting: a snapshot of detected workspaces. */
connection.onRequest(STATUS_REQUEST, () =>
  Array.from(workspaces.values()).map((ws) => ({
    rootPath: ws.rootPath,
    discovery: ws.discovery,
    discoveryAsked: ws.discoveryAsked,
    discoverySource: ws.discoverySource,
    editorTrustGate,
    lastRun: ws.lastRun ? { id: ws.lastRun.id, location: ws.lastRun.location, trigger: ws.lastRun.trigger } : null,
    outputFile: ws.outputFile,
    traceViewer: { enabled: tracePreference.enabled, source: tracePreference.source },
    traces: ws.traces
      ? { runId: ws.traces.runId, records: ws.traces.records.map(({ file, line, title, project, path: tracePath }) => ({ file, line, title, project, path: tracePath })) }
      : null,
    traceViewers: viewers.list(ws.rootPath).map(({ configPath, pid, currentPath, startedAt }) => ({ configPath, pid, currentPath, startedAt })),
    showBrowser: { enabled: browserPreference.enabled, source: browserPreference.source },
    browserServers: browsers.list(ws.rootPath).map(({ configPath, pid, wsEndpoint, startedAt, state }) => ({ configPath, pid, wsEndpoint, startedAt, state })),
    picks: ws.configs.flatMap((c) => picks.get(c.configPath) ?? []).map(insertPosition),
    marks: {
      runId: ws.marks.runId,
      active: Array.from(ws.marks.active, ([file, lines]) => Array.from(lines, ([line, count]) => ({ file, line, count }))).flat(),
      finished: Array.from(ws.marks.finished, ([file, lines]) => Array.from(lines, ([line, mark]) => ({ file, line, ...mark }))).flat(),
    },
    configs: ws.configs.map((c) => ({
      configPath: c.configPath,
      playwrightVersion: formatVersion(c.playwrightVersion),
      supported: c.supported,
      active: isActive(c),
      rootDir: c.rootDir,
      testDirs: c.testDirs,
      discoveryState: c.discoveryState,
      testCount: c.tests.length,
      projects: c.projects,
      selectedProjects: c.selection.projects,
      selectionSource: c.selection.source,
    })),
  })),
);

// Feature 008: no viewer outlives the server (research R7). Feature 009: nor does a browser server (FR-011).
connection.onShutdown(() => {
  for (const { timer } of watchTimers.values()) clearTimeout(timer);
  for (const pick of picks.values()) pick.client.close();
  picks.clear();
  watchTimers.clear();
  viewers.closeAll();
  browsers.closeAll();
});
connection.onExit(() => {
  viewers.closeAll(true);
  browsers.closeAll(true);
});
process.on('exit', () => {
  viewers.closeAll(true);
  browsers.closeAll(true);
});

documents.listen(connection);
connection.listen();
