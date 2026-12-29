// @vitest-environment node
// 仅检查能够静态确定的同组控件。条件分支、插槽和渲染后的尺寸需要操作页面复核。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function actionProblems(code: string, file: string): string[] {
  const root = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const issues: string[] = [];
  const names = new Map<string, string>();
  for (const statement of root.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const source = statement.moduleSpecifier.text;
    if (!/^@\/ui(?:\/|$)|^react-router(?:-dom)?$/.test(source)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements) names.set(item.name.text, (item.propertyName ?? item.name).text);
    }
  }
  const kind = (tag: Tag) => {
    const name = tag.tagName.getText(root);
    return names.get(name) ?? name;
  };
  const prop = (tag: Tag, name: string) =>
    tag.attributes.properties.find(
      (attr): attr is ts.JsxAttribute => ts.isJsxAttribute(attr) && attr.name.getText(root) === name,
    );
  const literal = (tag: Tag, name: string) => {
    const field = prop(tag, name);
    if (!field) return undefined;
    if (!field.initializer) return true;
    const value = ts.isJsxExpression(field.initializer) ? field.initializer.expression : field.initializer;
    if (value && ts.isStringLiteralLike(value)) return value.text;
    return value?.kind === ts.SyntaxKind.TrueKeyword ? true : null;
  };
  const prominent = (tag: Tag) => {
    if (
      !['Button', 'ButtonLink'].includes(kind(tag)) ||
      tag.attributes.properties.some(ts.isJsxSpreadAttribute)
    )
      return false;
    const style = literal(tag, 'variant');
    return (style === undefined || style === 'primary') && literal(tag, 'block') === true;
  };
  const interactive = (tag: Tag) => {
    const type = kind(tag);
    if (type === 'ListRow') return !!(prop(tag, 'to') || prop(tag, 'onClick'));
    if (type === 'a') return !!prop(tag, 'href');
    return ['button', 'Button', 'ButtonLink', 'IconButton', 'Link', 'NavLink', 'Chip'].includes(type);
  };
  const report = (tag: Tag, detail: string) => {
    const { line } = root.getLineAndCharacterOfPosition(tag.getStart(root));
    issues.push(`${file}:${line + 1} ${detail}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const siblings: Tag[] = [];
      for (const child of node.children) {
        if (ts.isJsxElement(child)) siblings.push(child.openingElement);
        if (ts.isJsxSelfClosingElement(child)) siblings.push(child);
      }
      if (ts.isJsxElement(node) && interactive(node.openingElement)) {
        for (const tag of siblings.filter(interactive))
          report(tag, '点击控件不能直接套在另一个点击控件中。请并列放置。');
      }
      const primary = siblings.filter(prominent);
      if (primary.length > 1)
        report(primary[1], '同组并列了多个整行主按钮。核对当前操作，其他入口可用列表或次操作。');
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const label = literal(node, 'label');
      if (kind(node) === 'IconButton' && typeof label === 'string' && !label.trim())
        report(node, '图标按钮需要可读名称。');
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return issues;
}

it('界面代码中保留清晰的操作层级和可访问名称', () => {
  const problems: string[] = [];
  for (const folder of ['src/app', 'src/features', 'src/ui']) {
    for (const name of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.tsx')) continue;
      const file = join(folder, name);
      problems.push(...actionProblems(readFileSync(file, 'utf8'), file));
    }
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

it('能识别整行主按钮堆叠、点击嵌套、空的图标名称，条件分支和次操作保持可用', () => {
  const issues = (body: string) =>
    actionProblems(`import { Button as Action } from '@/ui'; const view = <div>${body}</div>`, 'example.tsx');
  expect(
    issues('<Action block>A</Action><ButtonLink block={true} variant="primary" to="/">B</ButtonLink>'),
  ).toHaveLength(1);
  expect(issues('<Link to="/"><button>编辑</button></Link>')).toHaveLength(1);
  expect(issues('<IconButton label={" "}/>')).toHaveLength(1);
  expect(issues('<Action block>A</Action><Button block variant="secondary">B</Button>')).toEqual([]);
  expect(issues('{loading ? <Button block>A</Button> : <Button block>B</Button>}')).toEqual([]);
  expect(issues('<Button block={false}/><Button block/><Button block variant={kind}/>')).toEqual([]);
});

it('独立检出也能从开发说明找到移动规范、正式组件和测试', () => {
  const guide = 'docs/MOBILE_UX.md';
  for (const file of ['AGENTS.md', 'README.md', 'docs/DESIGN.md']) {
    const path = relative(dirname(file), guide).replaceAll('\\', '/');
    expect(readFileSync(file, 'utf8'), file).toContain('](' + path + ')');
  }
  const source = readFileSync(guide, 'utf8');
  for (const [, ref] of source.matchAll(/\]\(([^)]+)\)/g)) {
    if (!ref.startsWith('.')) continue;
    expect(existsSync(resolve(dirname(guide), ref.split('#')[0])), ref).toBe(true);
  }
});
