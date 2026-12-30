// @vitest-environment node
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('排期转换可单文件加载，不依赖页面或招募文案的运行时代码', () => {
  // 跨仓专项单独加载此文件。检查编译产物，允许从正式客户端引入类型。
  const fileName = 'src/features/manage/effective-schedule.ts';
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const { importedFiles } = ts.preProcessFile(outputText, true, true);
  expect(importedFiles.map((file) => file.fileName)).toEqual([]);
});
