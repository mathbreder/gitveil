import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd());

const readJson = (relative: string): Record<string, string> =>
  JSON.parse(readFileSync(join(ROOT, relative), 'utf8')) as Record<string, string>;

const placeholdersOf = (message: string): string[] =>
  [ ...message.matchAll(/\{(\d+)\}/g) ].map((match) => match[1] ?? '').sort();

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }

    return path.endsWith('.ts') ? [ path ] : [];
  });

type StaticString = ts.NoSubstitutionTemplateLiteral | ts.StringLiteral;

const isStaticString = (node: ts.Expression): node is StaticString =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

const translatableLiterals = (file: string): string[] => {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 't'
      && ts.isPropertyAccessExpression(node.expression.expression)
      && node.expression.expression.name.text === 'l10n'
    ) {
      const [ first ] = node.arguments;
      if (first !== undefined && isStaticString(first)) {
        found.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return found;
};

const englishBundle = readJson('l10n/bundle.l10n.json');
const portugueseBundle = readJson('l10n/bundle.l10n.pt-br.json');

describe('runtime message bundles', () => {
  it('pt-br defines exactly the same keys as the English source bundle', () => {
    const missing = Object.keys(englishBundle).filter((key) => !(key in portugueseBundle));
    const extra = Object.keys(portugueseBundle).filter((key) => !(key in englishBundle));
    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
  });

  it('keeps placeholders identical between source and translation', () => {
    for (const [ key, english ] of Object.entries(englishBundle)) {
      const translated = portugueseBundle[key];
      expect(translated, key).toBeTruthy();
      expect(placeholdersOf(translated ?? ''), key).toEqual(placeholdersOf(english));
    }
  });

  it('contains every literal passed to vscode.l10n.t in the source tree', () => {
    const used = sourceFiles(join(ROOT, 'src')).flatMap(translatableLiterals);
    expect(used.length).toBeGreaterThan(0);
    const missing = [ ...new Set(used) ].filter((message) => !(message in englishBundle));
    expect(missing).toEqual([]);
  });

  it('leaves English text unchanged only for the intentional technical terms', () => {
    const technicalTerms = new Set([ 'Exclude', 'Skip Worktree', 'Assume Unchanged', 'Pull' ]);
    const identical = Object.keys(englishBundle).filter(
      (key) => portugueseBundle[key] === englishBundle[key],
    );
    expect(identical.filter((key) => !technicalTerms.has(key))).toEqual([]);
  });
});

describe('manifest contributions', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as unknown;
  const placeholdersFrom = (value: unknown): string[] => {
    if (typeof value === 'string') {
      return [ ...value.matchAll(/%([^%]+)%/g) ].map((match) => match[1] ?? '');
    }
    if (Array.isArray(value)) {
      return value.flatMap(placeholdersFrom);
    }
    if (typeof value === 'object' && value !== null) {
      return Object.values(value).flatMap(placeholdersFrom);
    }

    return [];
  };
  const referenced = [ ...new Set(placeholdersFrom(manifest)) ];

  it('defines every %key% used by package.json in both manifest bundles', () => {
    const english = readJson('package.nls.json');
    const portuguese = readJson('package.nls.pt-br.json');
    expect(referenced.length).toBeGreaterThan(0);
    expect(referenced.filter((key) => !(key in english))).toEqual([]);
    expect(referenced.filter((key) => !(key in portuguese))).toEqual([]);
  });
});
