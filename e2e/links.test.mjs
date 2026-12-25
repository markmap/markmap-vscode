import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { URI } from 'vscode-uri';

const extension = readFileSync(new URL('../dist/extension.js', import.meta.url), 'utf8');
const document = `# Other

[duplicate]: https://example.com

## 006: Café outage, naïve retries and recovery

Unicode heading navigation must use the heading text.

## Duplicate

First occurrence.

## Duplicate

Second occurrence.
`;

function createHost(text = document, { languageId = 'markdown', openError } = {}) {
  const calls = { commands: [], opened: [], warnings: [], errors: [], revealed: [] };
  class Position {
    constructor(line, character) { Object.assign(this, { line, character }); }
  }
  class Selection {
    constructor(start, end) { Object.assign(this, { start, end }); }
  }
  const editor = { revealRange: (selection) => calls.revealed.push(selection) };
  const disposable = { dispose() {} };
  let provider;
  let receive;
  const api = {
    Uri: URI, Position, Selection, TextEditorRevealType: { InCenter: 1 },
    commands: {
      registerCommand: () => disposable,
      async executeCommand(command, ...args) {
        calls.commands.push({ command, args });
      },
    },
    workspace: {
      getConfiguration: () => ({ get: () => '' }),
      async openTextDocument(uri) {
        calls.opened.push(uri);
        if (openError) throw openError;
        return {
          uri,
          languageId,
          getText: () => text,
          positionAt(offset) {
            const lines = text.slice(0, offset).split('\n');
            return new Position(lines.length - 1, lines.at(-1).length);
          },
        };
      },
      onDidChangeTextDocument: () => disposable,
      onDidChangeConfiguration: () => disposable,
    },
    window: {
      registerCustomEditorProvider(_, value) { provider = value; return disposable; },
      onDidChangeTextEditorSelection: () => disposable,
      async showTextDocument() { return editor; },
      showWarningMessage: (message) => calls.warnings.push(message),
      showErrorMessage: (message) => calls.errors.push(message),
    },
  };
  const exports = {};
  runInNewContext(extension, {
    exports, TextEncoder, TextDecoder, setTimeout, clearTimeout,
    require(name) { assert.equal(name, 'vscode'); return api; },
  });
  exports.activate({ extensionUri: URI.file('/extension'), subscriptions: [] });
  provider.resolveCustomTextEditor({
    uri: URI.file('/workspace/sample.md'),
    getText: () => '# Root',
  }, {
    webview: {
      cspSource: 'self',
      asWebviewUri: (uri) => uri,
      onDidReceiveMessage(handler) { receive = handler; return disposable; },
      postMessage: async () => true,
    },
    onDidDispose() {},
  });
  return {
    calls, editor,
    async click(href) {
      receive({ type: 'openFile', data: href });
      await setImmediate();
    },
  };
}

test('Unicode and encoded fragments select the matching heading', async () => {
  for (const fragment of [
    '006-café-outage-naïve-retries-and-recovery',
    encodeURIComponent('006-café-outage-naïve-retries-and-recovery'),
  ]) {
    const { click, calls, editor } = createHost();
    await click(`./other.md#${fragment}`);
    assert.equal(calls.opened[0].path, '/workspace/other.md');
    assert.equal(editor.selection?.start.line, 4);
    assert.equal(calls.revealed.length, 1);
    assert.deepEqual(calls.warnings, []);
    assert.deepEqual(calls.errors, []);
  }
});

test('duplicate headings are numbered in document order', async () => {
  const { click, editor } = createHost();
  await click('./other.md#duplicate-1');
  assert.equal(editor.selection?.start.line, 12);
});

test('headings are slugged by their rendered text', async () => {
  const text = [
    '# Root', '',
    '## [Link](https://example.com) and **bold** `code`', '',
    '## Picture ![alt](a.png) <!-- markmap: fold -->', '',
  ].join('\n');
  for (const [fragment, line] of [
    ['link-and-bold-code', 2],
    ['picture', 4],
  ]) {
    const { click, editor } = createHost(text);
    await click(`./other.md#${fragment}`);
    assert.equal(editor.selection?.start.line, line, fragment);
  }
});

test('front matter and code blocks are not headings; setext headings are', async () => {
  const text = [
    '---', 'title: Title', '---', '',
    '```sh', '# Setup', '```', '',
    'Setup', '=====', '',
  ].join('\n');
  const { click, editor } = createHost(text);
  await click('./other.md#setup');
  assert.equal(editor.selection?.start.line, 8);
});

test('encoded file paths are decoded separately from the heading fragment', async () => {
  const { click, calls, editor } = createHost();
  await click('./other%20notes.md#duplicate');
  assert.equal(calls.opened[0].path, '/workspace/other notes.md');
  assert.equal(editor.selection?.start.line, 8);
});

test('links without fragments retain the existing file opener', async () => {
  const { click, calls } = createHost();
  await click('./other.md');
  assert.equal(calls.commands[0].command, 'vscode.open');
  assert.equal(calls.commands[0].args[0].path, '/workspace/other.md');
  assert.deepEqual(calls.opened, []);
});

test('missing headings open the source and report the missing anchor', async () => {
  const { click, calls, editor } = createHost();
  await click('./other.md#missing');
  assert.equal(calls.opened[0].path, '/workspace/other.md');
  assert.equal(calls.warnings.length, 1);
  assert.equal(editor.selection, undefined);
});

test('non-Markdown fragments retain the VS Code file opener', async () => {
  const { click, calls } = createHost('', { languageId: 'plaintext' });
  await click('./other.txt#section');
  assert.equal(calls.commands.length, 1);
  assert.equal(calls.commands[0].command, 'vscode.open');
  assert.equal(calls.commands[0].args[0].path, '/workspace/other.txt');
  assert.equal(calls.commands[0].args[0].fragment, 'section');
  assert.deepEqual(calls.errors, []);
});

test('unreadable target documents report an error', async () => {
  const { click, calls } = createHost('', { openError: new Error('File not found') });
  await click('./missing.md#heading');
  assert.equal(calls.errors.length, 1);
  assert.deepEqual(calls.warnings, []);
  assert.deepEqual(calls.commands, []);
});

test('external schemes, absolute paths and encoded traversal stay blocked', async () => {
  for (const href of [
    '../other.md#duplicate', '%2e%2e/other.md#duplicate',
    '/other.md#duplicate', '//host/other.md#duplicate',
    'file:///other.md#duplicate', 'https://example.com/other.md#duplicate',
    './other.md?query#duplicate',
  ]) {
    const { click, calls } = createHost();
    await click(href);
    assert.deepEqual(calls.opened, [], href);
    assert.deepEqual(calls.commands, [], href);
  }
});
