type Argument = number | string;

const format = (message: string, args: readonly Argument[]): string =>
  message.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args[Number(index)];

    return value === undefined ? match : String(value);
  });

export const l10n = {
  t: (message: string, ...args: Argument[]): string => format(message, args),
};

export const window = {
  showWarningMessage: (): Promise<undefined> => Promise.resolve(undefined),
  showInformationMessage: (): Promise<undefined> => Promise.resolve(undefined),
  showErrorMessage: (): Promise<undefined> => Promise.resolve(undefined),
  showQuickPick: (): Promise<undefined> => Promise.resolve(undefined),
  showInputBox: (): Promise<undefined> => Promise.resolve(undefined),
  showOpenDialog: (): Promise<undefined> => Promise.resolve(undefined),
  showTextDocument: (): Promise<undefined> => Promise.resolve(undefined),
  withProgress: async <T>(_options: unknown, task: () => Promise<T>): Promise<T> => task(),
};

export const workspace = {
  textDocuments: [],
  workspaceFolders: undefined,
  getConfiguration: () => ({
    get: <T>(_key: string, fallback?: T): T | undefined => fallback,
  }),
  onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
  fs: {
    stat: (): Promise<never> => Promise.reject(new Error('not mocked')),
  },
};

export const commands = {
  executeCommand: (): Promise<undefined> => Promise.resolve(undefined),
  registerCommand: () => ({ dispose: () => undefined }),
};

export const extensions = {
  getExtension: (): undefined => undefined,
};

export const FileType = { File: 1, Directory: 2 } as const;

export const ProgressLocation = { Notification: 15 } as const;

export const TreeItemCollapsibleState = {
  None: 0,
  Collapsed: 1,
  Expanded: 2,
} as const;

export class TreeItem {
  public id?: string;
  public description?: string;
  public tooltip?: unknown;
  public iconPath?: unknown;
  public resourceUri?: unknown;
  public contextValue?: string;
  public command?: unknown;

  constructor(
    public readonly label: string,
    public readonly collapsibleState?: number,
  ) {}
}

export class MarkdownString {
  constructor(public readonly value = '') {}
}

export class EventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  public readonly event = (listener: (value: T) => void): { dispose: () => void } => {
    this.listeners.add(listener);

    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };

  public fire(value: T): void {
    for (const listener of [ ...this.listeners ]) {
      listener(value);
    }
  }

  public dispose(): void {
    this.listeners.clear();
  }
}

export class ThemeIcon {
  constructor(
    public readonly id: string,
    public readonly color?: ThemeColor,
  ) {}
}

export class ThemeColor {
  constructor(public readonly id: string) {}
}

export const Uri = {
  file: (fsPath: string) => ({ fsPath, scheme: 'file' }),
  joinPath: (base: { readonly fsPath: string }, ...segments: string[]) => ({
    fsPath: [ base.fsPath.replace(/[\\/]+$/, ''), ...segments ].join('/'),
    scheme: 'file',
  }),
};
