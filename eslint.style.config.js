import { defineConfig } from 'eslint/config';
import base from './eslint.config.js';

/** Member signatures (interfaces, `declare module`, overloads) stay on one line whatever their length: not property initializers. */
const declarationLine = String.raw`^\s*((public|protected|private|static|abstract|readonly|declare)\s+)*[\w$]+\??(<.*>)?(\(.*\))?\s*:\s*(?!.*\s=\s).+;$`;

/** Statements an `if` may keep on its own line without braces (CODE_STYLE.md, Functions). */
const jumpStatements = new Set(['ReturnStatement', 'ContinueStatement', 'BreakStatement', 'ThrowStatement']);

/**
 * Reports `body` unless it is a block with its statements on their own lines; the fix wraps it, and `@stylistic/indent` then fixes
 * the indentation.
 */
function checkBody(context, body, message) {
  const isBlock = body.type === 'BlockStatement';
  const isOneLineBlock = isBlock && body.body.length > 0 && body.loc.start.line === body.loc.end.line;

  if (isBlock && !isOneLineBlock) return;

  context.report({
    node: body,
    messageId: message,
    fix(fixer) {
      const text = context.sourceCode.getText(body);
      const statements = isBlock ? text.slice(1, -1).trim() : text;

      return fixer.replaceText(body, `{\n${statements}\n}`);
    }
  });
}

/** Loop bodies use braces, with the body on its own lines. */
export const loopBraces = {
  meta: {
    type: 'layout',
    fixable: 'code',
    schema: [],
    messages: { braces: 'Loop bodies use braces, with the body on its own lines.' }
  },
  create(context) {
    function check(node) {
      checkBody(context, node.body, 'braces');
    }

    return { ForStatement: check, ForInStatement: check, ForOfStatement: check, WhileStatement: check, DoWhileStatement: check };
  }
};

/** `if` and `else` bodies use braces, with the body on its own lines, except a single `return`, `continue`, `break` or `throw`. */
export const ifBraces = {
  meta: {
    type: 'layout',
    fixable: 'code',
    schema: [],
    messages: { braces: 'Only a single return, continue, break or throw may follow an if without braces.' }
  },
  create(context) {
    function check(body) {
      if (body === null || body.type === 'IfStatement' || jumpStatements.has(body.type)) return;
      checkBody(context, body, 'braces');
    }

    return {
      IfStatement(node) {
        check(node.consequent);
        check(node.alternate);
      }
    };
  }
};

export default defineConfig([
  base,
  {
    files: ['src/**/*.ts'],
    linterOptions: { reportUnusedDisableDirectives: 'warn' },
    plugins: { style: { rules: { 'loop-braces': loopBraces, 'if-braces': ifBraces } } },
    rules: {
      'style/loop-braces': 'warn',
      'style/if-braces': 'warn',
      'max-depth': ['warn', 3],
      'max-params': ['warn', 7],
      'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['warn', { max: 20, skipBlankLines: true, skipComments: true, IIFEs: true }],
      complexity: ['warn', 10],
      'no-nested-ternary': 'warn',
      '@stylistic/max-len': ['warn', {
        code: 160,
        ignorePattern: declarationLine,
        ignoreComments: true,
        ignoreStrings: true,
        ignoreTemplateLiterals: true,
        ignoreUrls: true
      }],
      '@stylistic/padding-line-between-statements': ['warn',
        { blankLine: 'always', prev: 'block-like', next: '*' },
        { blankLine: 'always', prev: ['const', 'let'], next: '*' },
        { blankLine: 'any', prev: ['const', 'let'], next: ['const', 'let'] }
      ]
    }
  }
]);
