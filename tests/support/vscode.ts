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
};

export const workspace = {
  textDocuments: [],
  workspaceFolders: undefined,
  getConfiguration: () => ({
    get: <T>(_key: string, fallback?: T): T | undefined => fallback,
  }),
};

export const FileType = { File: 1, Directory: 2 } as const;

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
};
