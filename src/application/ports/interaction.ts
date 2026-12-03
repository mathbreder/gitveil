export type UnsavedEditorPort = {
  listDirtyFiles(root: string): readonly string[];
};

export type ClockPort = {
  nowIso(): string;
};

export type IdGeneratorPort = {
  next(): string;
};
