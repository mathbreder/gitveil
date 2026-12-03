import { type DirectoryChild } from '../../domain/directory-split';
import { type Result } from '../../domain/result';
import { type Transaction } from '../../domain/transaction';
import { type GitFailure, type RegistryDocument, type RepositoryContext } from '../types';

export type RegistryPort = {
  load(context: RepositoryContext): Promise<RegistryDocument>;
  save(context: RepositoryContext, document: RegistryDocument): Promise<void>;
};

export type JournalPort = {
  read(context: RepositoryContext): Promise<Transaction | undefined>;
  write(context: RepositoryContext, transaction: Transaction): Promise<void>;
  clear(context: RepositoryContext): Promise<void>;
};

export type ExcludeFilePort = {
  read(context: RepositoryContext): Promise<string>;
  write(context: RepositoryContext, content: string): Promise<void>;
};

export type FileSystemPort = {
  exists(context: RepositoryContext, relativePath: string): Promise<boolean>;
  listDirectory(
    context: RepositoryContext,
    relativePath: string,
  ): Promise<Result<DirectoryChild[], string>>;
  readText(context: RepositoryContext, relativePath: string): Promise<string | undefined>;
  backupFiles(
    context: RepositoryContext,
    transactionId: string,
    relativePaths: readonly string[],
  ): Promise<Result<number, GitFailure>>;
  backupDirectory(context: RepositoryContext, transactionId: string): string;
  backupMatches(
    context: RepositoryContext,
    transactionId: string,
    relativePath: string,
  ): Promise<boolean>;
  restoreBackup(
    context: RepositoryContext,
    transactionId: string,
    relativePath: string,
  ): Promise<Result<void, GitFailure>>;
  discardBackups(context: RepositoryContext, transactionId: string): Promise<void>;
};
