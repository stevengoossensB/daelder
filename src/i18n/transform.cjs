/**
 * Finds the Dutch texts in a source file, and makes a screen show them in the language of the visitor (BE86 in
 * docs/beslissingen-belgie.md). Screens stay written in plain Dutch: the build wraps their texts (loader.cjs), and a
 * test collects the same texts and fails when a translation is missing.
 *
 * Only what the programmer wrote is translated. What a user typed, such as the name of a contact, is never looked up,
 * except when a screen shows it through one of SHOWN below.
 */
const { parse } = require('@babel/parser');
const MagicString = require('magic-string').default ?? require('magic-string');

/** Attributes that never hold a text. */
const NO_TEXT = new Set(
  ('className class href id htmlFor type name key variant size src rel target role autoComplete autoCapitalize inputMode pattern accept method action needs value defaultValue ' +
    'form side align style mode kind capture encType as lang dir testId sizes color fill stroke d viewBox xmlns transform collapsible country attribute defaultTheme nonce charSet').split(' '),
);
/** Attributes that hold a text, so a single word counts too. */
const TEXT = new Set('label title placeholder description hint text alt message error summary tooltip aria-label aria-description aria-valuetext heading caption empty legend question confirm confirmLabel submitLabel pendingLabel'.split(' '));
/** Members and variables that hold a text of the app itself: a message of a service, the label of a choice. */
const SHOWN = new Set(
  ('message error title label text hint reason problem problems warning warnings explanation summary question consequence notice advice heading caption tooltip term word words help info ' +
    'singular plural refused stopped why what missing note loss profit').split(' '),
);
const SHOWN_VARIABLES = new Set('error message hint summary problem warning reason notice refused stopped why title label quarter'.split(' '));
/** Lists of such texts: what a screen repeats for each of them is a text too. */
const LISTS = new Set('labels warnings problems provisional todo missing steps notes remarks'.split(' '));
/** Screens where a name that elsewhere holds what a user typed is a text of the app. */
const SHOWN_IN = {
  'instellingen/activiteit/page.tsx': new Set(['description', 'details']),
  'bank/bijwerken/bank-choice.tsx': new Set(['name']),
  'bank/bijwerken/guide.tsx': new Set(['name']),
};
/** Calls whose arguments are not texts. */
const NOT_SHOWN_CALLS = new Set(
  ('cn cva clsx fetch replace redirect revalidatePath revalidateTag startsWith endsWith includes indexOf split match test get set has delete append getAll addEventListener removeEventListener ' +
    'querySelector querySelectorAll getElementById closest matches getAttribute setAttribute sessionCan requireAction can require sql z describe setTheme createElement log warn debug assertNever parse padStart padEnd localeCompare').split(' '),
);

const LETTERS = /[A-Za-zÀ-ÿ]{2}/;
const collapse = (s) => s.replace(/\s+/g, ' ');

/** Whether this is a text for people, going by how it looks. `sure`: it stands where only texts stand. */
function isText(value, sure) {
  const s = value.replace(/\{\d+\}/g, '').trim();
  if (!LETTERS.test(s) || !/[a-zà-ÿ]/.test(s)) return false;
  if (/\s/.test(s) && /^[a-z0-9@:/[\].-]+(\s[a-z0-9@:/[\].-]+)*$/.test(s) && /@|-\d|cursor-|whitespace-/.test(s)) return false;
  if (sure) return true;
  if (/^[A-ZÀ-Ý][a-zà-ÿ’'-]+[a-zà-ÿ][.:!?]?$/.test(s)) return true;
  if (!/\s/.test(s) || !/[a-zà-ÿ]{3}/.test(s) || /^\(max-width|; ?path=|^; secure|-hint \S+-result$/.test(s)) return false;
  // Class names, addresses, queries.
  if (/(^|\s)-?(?:[a-z]+:)*[a-z]+(-[a-z0-9]+)*-?\[|(^|\s)(?:md|sm|lg|max-md|hover|focus|group|data|has|in|dark):/.test(s)) return false;
  if (/^(flex|grid|inline|block|text-|w-|h-|bg-|border|px-|py-|p-|m[btlrxy]?-|gap-|rounded|font-|absolute|relative|size-|sticky|sr-only|whitespace-|size-|divide-|items-)\S*(\s|$)/.test(s)) return false;
  return !/^(select|insert|update|delete|with|create|alter)\s/i.test(s) || /[.?!]$/.test(s);
}

/** JSX text as React shows it: lines are trimmed and joined with a space. */
function jsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  let last = 0;
  lines.forEach((l, i) => {
    if (/[^ \t]/.test(l)) last = i;
  });
  let out = '';
  lines.forEach((line, i) => {
    let l = line.replace(/\t/g, ' ');
    if (i !== 0) l = l.replace(/^ +/, '');
    if (i !== lines.length - 1) l = l.replace(/ +$/, '');
    if (l) out += l + (i !== last ? ' ' : '');
  });
  return out;
}

const calleeName = (c) => (c.type === 'Identifier' ? c.name : (c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') && !c.computed ? c.property.name : null);
const isConstant = (n) => n.type === 'Identifier' && /^[A-Z][A-Z0-9_]+$/.test(n.name);
const unwrap = (n) => (n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSSatisfiesExpression' || n.type === 'ParenthesizedExpression' ? unwrap(n.expression) : n);
/** `words` holds what a legal form calls things. */
const ofWords = (n) => isMember(n) && (n.object.name === 'words' || calleeName(n.object) === 'words' || ofWords(n.object));
const isMember = (n) => n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression';

function transform(source, filename) {
  const screen = filename.endsWith('x');
  const ast = parse(source, { sourceType: 'module', plugins: screen ? ['typescript', 'jsx'] : ['typescript'] });
  const out = new MagicString(source);
  /** Every text, as it is looked up: `{0}` stands for what is filled in. */
  const texts = [];
  let changed = false;
  /** Variables that hold a formatted amount or date. */
  const formatted = new Set();
  /** Variables that go over a list of texts, or over a constant of the screen. */
  const listed = new Set();
  const here = Object.entries(SHOWN_IN).find(([file]) => filename.replaceAll('\\', '/').endsWith(file))?.[1] ?? new Set();
  const isShown = (name) => SHOWN.has(name) || here.has(name);
  const isList = (n) => isConstant(n) || LISTS.has(isMember(n) && !n.computed ? n.property.name : n.name);
  const add = (key, node) => texts.push({ key, line: node.loc.start.line });
  const wrap = (node, before, after) => {
    // Attached to the expression itself, so that replacing the text around it keeps them, and an outer one goes outside.
    out.prependRight(node.start, before);
    out.appendLeft(node.end, after);
    changed = true;
  };

  function literal(node, value, ctx) {
    if (ctx.deny || !isText(value, ctx.sure)) return;
    const key = collapse(value).trim();
    add(key, node);
    if (!ctx.live) return;
    const call = `__t(${JSON.stringify(value)})`;
    out.overwrite(node.start, node.end, ctx.attribute ? `{${call}}` : call);
    changed = true;
  }

  function template(node, ctx) {
    const inner = { ...ctx, attribute: false };
    const key = node.quasis.map((q, i) => (i ? `{${i - 1}}` : '') + (q.value.cooked ?? '')).join('');
    const holes = key.replace(/\{\d+\}/g, '');
    const text = !ctx.deny && isText(key, ctx.sure && LETTERS.test(holes)) && !(ctx.sure ? /^[\w.:?=&#%+-]*[/:?=&#%+_-][\w/.:?=&#%+-]*$/ : /^[\w/.:?=&#%+-]*$/).test(holes);
    if (!text) return node.expressions.forEach((e) => (ctx.sure ? shown(e, inner) : visit(e, inner)));
    add(collapse(key).trim(), node);
    node.expressions.forEach((e) => (shown(e, { ...inner, sure: true })));
    if (!ctx.live) return;
    // `a ${b} c` becomes __f("a {0} c", [b]).
    out.overwrite(node.start, node.expressions[0].start, `__f(${JSON.stringify(key)}, [`);
    node.expressions.forEach((e, i) => {
      const next = node.expressions[i + 1];
      out.overwrite(e.end, next ? next.start : node.end, next ? ', ' : '])');
    });
    changed = true;
  }

  /** An expression whose result a visitor sees. Texts inside are wrapped where they stand, texts from elsewhere here. */
  function shown(node, ctx) {
    const n = unwrap(node);
    if (n.type === 'ConditionalExpression') {
      visit(n.test, { ...ctx, sure: false });
      shown(n.consequent, ctx);
      return shown(n.alternate, ctx);
    }
    if (n.type === 'LogicalExpression') {
      if (n.operator === '&&') visit(n.left, { ...ctx, sure: false });
      else shown(n.left, ctx);
      return shown(n.right, ctx);
    }
    if (ctx.live && !ctx.deny) {
      const name = calleeName(n);
      if ((n.type === 'Identifier' && (SHOWN_VARIABLES.has(n.name) || /(Word|Label)$/.test(n.name) || listed.has(n.name) || formatted.has(n.name) || isConstant(n))) || (isMember(n) && (n.computed ? isList(n.object) && !isConstant(n.object) : isShown(name) || listed.has(n.object.name) || ofWords(n)))) {
        visit(n, { ...ctx, sure: false });
        return wrap(n, formatted.has(n.name) ? '__n(' : '__x(', ')');
      }
      if (n.type === 'CallExpression') {
        const called = calleeName(n.callee);
        if (called && (/^format([A-Z]|$)/.test(called) || (isMember(n.callee) && formatted.has(n.callee.object.name)))) {
          visit(n, { ...ctx, sure: false });
          return wrap(n, '__n(', ')');
        }
        // The text itself is looked up, not what is left of it.
        if (isMember(n.callee) && /^(toLowerCase|toUpperCase|replace|trim)$/.test(called)) {
          shown(n.callee.object, { ...ctx, member: true });
          return n.arguments.forEach((a) => visit(a, { ...ctx, sure: false, deny: ctx.deny || /Literal$/.test(a.type) }));
        }
        const joined = called === 'join' && isMember(n.callee) && SHOWN.has(n.callee.object.name ?? calleeName(n.callee.object));
        if (joined || (n.callee.type === 'Identifier' && !/^(use[A-Z]|t$)/.test(called))) {
          visit(n, { ...ctx, sure: false });
          return wrap(n, '__x(', ')');
        }
      }
    }
    visit(node, ctx);
  }

  function children(node, ctx) {
    const kids = node.children;
    /** @type {{ node: any; text: string | null }[]} */
    const parts = [];
    for (const k of kids) {
      if (k.type === 'JSXText') {
        const text = jsxText(k.extra.raw.replace(/&[a-z#0-9]+;/gi, (e) => (e === '&nbsp;' ? '\u00a0' : k.value.length ? decode(e) : e)));
        if (text) parts.push({ node: k, text });
        else parts.push({ node: k, text: '' });
      } else if (k.type === 'JSXExpressionContainer' && k.expression.type === 'StringLiteral') parts.push({ node: k, text: k.expression.value });
      else if (k.type === 'JSXExpressionContainer' && k.expression.type === 'JSXEmptyExpression') parts.push({ node: k, text: '' });
      else parts.push({ node: k, text: null });
    }
    const visitPart = (p) => {
      if (p.text !== null) return;
      if (p.node.type === 'JSXExpressionContainer') shown(p.node.expression, { ...ctx, sure: true, attribute: false });
      else visit(p.node, { ...ctx, sure: false, attribute: false });
    };
    const worded = (p) => p.text !== null && isText(p.text, true);
    let from = parts.findIndex(worded);
    let to = parts.length - 1 - [...parts].reverse().findIndex(worded);
    if (from < 0 || ctx.deny) return parts.forEach(visitPart);
    // What is filled in at the edge of the sentence belongs to it; an icon or a block of its own does not.
    const filled = (p) => p && (p.text !== null || (p.node.type === 'JSXExpressionContainer' && !/JSX|Logical/.test(unwrap(p.node.expression).type) && !(unwrap(p.node.expression).type === 'CallExpression' && calleeName(unwrap(p.node.expression).callee) === 'map')));
    while (from > 0 && filled(parts[from - 1])) from--;
    while (to < parts.length - 1 && filled(parts[to + 1])) to++;
    while (parts[from].text === '') from++;
    while (parts[to].text === '') to--;
    parts.forEach(visitPart);
    let key = '';
    const args = [];
    for (const p of parts.slice(from, to + 1)) {
      if (p.text !== null) key += p.text;
      else key += `{${args.push(p.node) - 1}}`;
    }
    add(collapse(key).trim(), parts[from].node);
    if (!ctx.live) return;
    const start = parts[from].node.start;
    const end = parts[to].node.end;
    if (args.length === 0) out.overwrite(start, end, `{__t(${JSON.stringify(key)})}`);
    else {
      let at = start;
      args.forEach((a, i) => {
        const container = a.type === 'JSXExpressionContainer';
        const open = container ? a.expression.start : a.start;
        const close = container ? a.expression.end : a.end;
        const lead = i === 0 ? `{__r(${JSON.stringify(key)}, [` : '';
        // Parentheses: an expression may hold a comma or a comment.
        if (at < open) out.remove(at, open);
        out.prependRight(open, `${lead}(`);
        at = close;
        const next = args[i + 1];
        const stop = next ? (next.type === 'JSXExpressionContainer' ? next.expression.start : next.start) : end;
        out.appendLeft(at, next ? '), ' : ')])}');
        // The text up to the next one is in the key already.
        if (at < stop) out.remove(at, stop);
        at = stop;
      });
    }
    changed = true;
  }

  function visit(node, ctx) {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'Directive':
        return;
      case 'StringLiteral':
        return literal(node, node.value, ctx);
      case 'TemplateLiteral':
        if (node.expressions.length === 0) return literal(node, node.quasis[0].value.cooked ?? '', ctx);
        return template(node, ctx);
      case 'TaggedTemplateExpression':
        return node.quasi.expressions.forEach((e) => visit(e, { ...ctx, sure: false }));
      case 'BinaryExpression':
        for (const side of [node.left, node.right]) visit(side, node.operator === '+' ? ctx : { ...ctx, sure: false, deny: ctx.deny || unwrap(side).type === 'StringLiteral' });
        return;
      case 'SwitchCase':
        return node.consequent.forEach((s) => visit(s, { ...ctx, sure: false }));
      case 'ObjectProperty':
        if (node.computed) visit(node.key, { ...ctx, sure: false, deny: true });
        if (!node.computed && !here.has(node.key.name) && /^(id|key|value|name|href|className|testId|kind|type|code|action|mimeType|filename)$/.test(node.key.name ?? node.key.value ?? '') && /Literal$/.test(node.value.type)) return;
        if (ctx.live && !node.shorthand && SHOWN.has(node.key.name)) return shown(node.value, { ...ctx, sure: true });
        return visit(node.value, { ...ctx, sure: ctx.labels === true });
      case 'CallExpression':
      case 'OptionalCallExpression':
      case 'NewExpression': {
        visit(node.callee, { ...ctx, sure: false });
        const name = calleeName(node.callee);
        if (ctx.live && /^(map|flatMap)$/.test(name) && isMember(node.callee) && isList(node.callee.object)) {
          const p = node.arguments[0]?.params?.[0];
          const names = !p ? [] : p.type === 'Identifier' ? [p.name] : p.type === 'ArrayPattern' ? p.elements.map((e) => e?.name) : p.type === 'ObjectPattern' ? p.properties.map((q) => q.value?.name) : [];
          const added = names.filter((x) => x && !listed.has(x));
          added.forEach((x) => listed.add(x));
          node.arguments.forEach((a) => visit(a, { ...ctx, sure: false }));
          return added.forEach((x) => listed.delete(x));
        }
        // The name of a country follows the language as well.
        if (name === 'countryName' && ctx.live && node.arguments[0]?.value === 'nl') {
          out.overwrite(node.arguments[0].start, node.arguments[0].end, '__language()');
          changed = true;
          return visit(node.arguments[1], { ...ctx, sure: false });
        }
        if (name === 'plural') return node.arguments.forEach((a, i) => visit(a, { ...ctx, sure: i > 0 }));
        const silent = NOT_SHOWN_CALLS.has(name) || (node.type === 'NewExpression' && /^(Error|MoneyError|RegExp|URL|Set|Map|Date)$/.test(name)) || (isMember(node.callee) && node.callee.object.name === 'console');
        if (isMember(node.callee) && node.callee.object.name === 'toast') return node.arguments.forEach((a) => shown(a, { ...ctx, sure: true }));
        for (const a of node.arguments) visit(a, { ...ctx, sure: false, deny: ctx.deny || (silent && /Literal$/.test(a.type)) });
        return;
      }
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        visit(node.object, { ...ctx, sure: false, member: true });
        if (node.computed) visit(node.property, { ...ctx, sure: false, deny: true });
        if (ctx.live && !ctx.deny && !ctx.member && node.computed && isConstant(node.object)) wrap(node, '__x(', ')');
        return;
      case 'VariableDeclarator':
        if (node.id.type === 'Identifier' && node.init && !/Function/.test(node.init.type) && /^[^=]*\bformat(Euro|DateNl)\(/.test(source.slice(node.init.start, node.init.end))) formatted.add(node.id.name);
        // `const w = WORDS[kind]`: what it holds are texts.
        if (node.id.type === 'Identifier' && node.init && isMember(unwrap(node.init)) && unwrap(node.init).computed && isConstant(unwrap(node.init).object)) listed.add(node.id.name);
        // The labels of the choices of a screen: a single word counts too.
        return visit(node.init, { ...ctx, sure: false, member: false, labels: /(^|_)(LABELS|NAMES|WORDS)$/.test(node.id.name ?? '') && unwrap(node.init ?? node.id).type === 'ObjectExpression' });
      case 'AssignmentExpression':
        return visit(node.right, { ...ctx, sure: false });
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ObjectMethod':
      case 'ClassMethod':
        node.params.forEach((p) => visit(p, { ...ctx, live: screen, sure: false, member: false, labels: false }));
        return visit(node.body, { ...ctx, live: screen, member: false, labels: false });
      case 'ExportNamedDeclaration': {
        const d = node.declaration?.declarations?.[0];
        // The title of the browser tab: asked per request, not once at the start.
        if (screen && d?.id.name === 'metadata' && d.init?.type === 'ObjectExpression') {
          visit(d.init, { ...ctx, live: true });
          out.overwrite(d.start, d.init.start, 'generateMetadata = () => (');
          out.appendRight(d.init.end, ')');
          return;
        }
        return visit(node.declaration, ctx);
      }
      case 'JSXAttribute': {
        const name = node.name.type === 'JSXNamespacedName' ? node.name.name.name : node.name.name;
        if (!node.value) return;
        const deny = ctx.deny || NO_TEXT.has(name) || name.startsWith('data-') || /ClassName$|^on[A-Z]/.test(name);
        const sure = TEXT.has(name);
        // What happens on a click can show a message; the name of the attribute only says that it is no text itself.
        if (/^on[A-Z]|^(render|action|style)$/.test(name)) return visit(node.value.expression ?? node.value, { ...ctx, sure: false });
        if (node.value.type === 'StringLiteral') return literal(node.value, node.value.value, { ...ctx, sure, deny, attribute: true });
        if (node.value.type !== 'JSXExpressionContainer') return visit(node.value, { ...ctx, sure: false });
        return sure && !deny ? shown(node.value.expression, { ...ctx, sure }) : visit(node.value.expression, { ...ctx, sure: false, deny });
      }
      case 'JSXElement':
      case 'JSXFragment': {
        const tag = node.openingElement?.name.name;
        const own = { ...ctx, deny: tag === 'style' || tag === 'script', sure: false, member: false };
        node.openingElement?.attributes.forEach((a) => visit(a.type === 'JSXSpreadAttribute' ? a.argument : a, own));
        return children(node, own);
      }
      case 'JSXExpressionContainer':
        return visit(node.expression, ctx);
      case 'ConditionalExpression':
        visit(node.test, { ...ctx, sure: false });
        visit(node.consequent, ctx);
        return visit(node.alternate, ctx);
      case 'TSAsExpression':
      case 'TSNonNullExpression':
      case 'TSSatisfiesExpression':
        return visit(node.expression, ctx);
      default:
        if (node.type.startsWith('TS')) return;
        for (const [k, v] of Object.entries(node)) {
          if (k === 'loc' || k === 'extra' || k.endsWith('omments') || k === 'typeAnnotation' || k === 'returnType' || k === 'typeParameters' || k === 'directives') continue;
          const inner = node.type === 'LogicalExpression' ? ctx : { ...ctx, sure: false, member: false };
          if (Array.isArray(v)) v.forEach((c) => visit(c, inner));
          else if (v && typeof v === 'object') visit(v, inner);
        }
    }
  }

  visit(ast.program, { live: false, deny: false, sure: false, attribute: false, member: false });
  if (screen && changed) out.append("\nimport { __f, __language, __n, __r, __t, __x } from '@/i18n/runtime';\n");
  return { texts, code: screen && changed ? out.toString() : source, map: screen && changed ? out.generateMap({ source: filename, includeContent: true, hires: true }) : null };
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': '\u00a0', '&euro;': '€' };
const decode = (e) => ENTITIES[e] ?? e;

module.exports = { transform, isText };
