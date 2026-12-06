// 生成 PWA 图标：把 public/favicon.svg 光栅化为 PNG。
// 用法：pnpm icons   （需要 devDependency sharp；产物已随仓库提交，一般无需重跑）
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = await readFile(path.join(root, 'public/favicon.svg'));
const outDir = path.join(root, 'public/icons');
await mkdir(outDir, { recursive: true });

// maskable：图形收进安全区（四周各留约 10%），底色铺满。
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" fill="#C4001B"/>
  <g transform="translate(32 32) scale(.74) translate(-32 -32)">
    <path d="M32 9.5 50 16v14.2c0 10.9-7.2 18.6-18 22.3-10.8-3.7-18-11.4-18-22.3V16z" fill="#fff"/>
    <path d="M28.6 21.5h6.8v7.1h7.1v6.8h-7.1v7.1h-6.8v-7.1h-7.1v-6.8h7.1z" fill="#C4001B"/>
  </g>
</svg>`;

const jobs = [
  { file: path.join(outDir, 'icon-192.png'), size: 192, input: svg },
  { file: path.join(outDir, 'icon-512.png'), size: 512, input: svg },
  { file: path.join(outDir, 'maskable-512.png'), size: 512, input: Buffer.from(maskable) },
  { file: path.join(root, 'public/apple-touch-icon.png'), size: 180, input: Buffer.from(maskable) },
];

for (const job of jobs) {
  await sharp(job.input, { density: 384 }).resize(job.size, job.size).png({ compressionLevel: 9 }).toFile(job.file);
  console.log('wrote', path.relative(root, job.file));
}
