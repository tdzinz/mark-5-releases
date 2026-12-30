// Đóng bộ cài rồi ký bản phát hành. Không tự đăng lên mạng.
//   node scripts/phat-hanh.mjs            -> release/Mark-5-Setup-<bản>.exe, .blockmap, latest.yml đã ký
// Khóa ký nằm ngoài dự án, ở ~/.mark5/khoa-ky-cap-nhat.pem. Mất khóa này thì máy đang dùng không nhận bản mới nữa.
import { build } from 'electron-builder';
import yaml from 'js-yaml';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const { isGenuine, signedText } = createRequire(import.meta.url)('../electron/updater.cjs');

export async function release({ config, keyFile, publicKey }) {
  for (let attempt = 1; ; attempt++) {
    try {
      await build({ projectDir: root, win: ['nsis'], publish: 'never', config });
      break;
    } catch (error) {
      // Trình diệt virus hay giữ file .exe vài giây sau khi nó vừa được tạo hoặc chạy
      if (attempt === 4 || !/EBUSY|EPERM/.test(String(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  const out = path.resolve(root, config.directories.output);
  const manifest = path.join(out, 'latest.yml');
  const info = yaml.load(fs.readFileSync(manifest, 'utf8'));
  const setup = fs.readFileSync(path.join(out, info.files[0].url));
  const sha512 = crypto.createHash('sha512').update(setup).digest('base64');
  if (sha512 !== info.files[0].sha512 || setup.length !== info.files[0].size) throw new Error('latest.yml không khớp bộ cài');
  info.mark5Signature = crypto.sign(null, Buffer.from(signedText(info)), fs.readFileSync(keyFile, 'utf8')).toString('base64');
  if (!isGenuine(info, publicKey)) throw new Error('Chữ ký không khớp khóa công khai trong app');
  fs.writeFileSync(manifest, yaml.dump(info, { lineWidth: -1 }));
  return { version: info.version, setup: path.join(out, info.files[0].url), manifest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const { build: config } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const done = await release({
    config: { ...config, releaseInfo: { releaseNotes: fs.readFileSync(path.join(root, 'release-notes.md'), 'utf8').trim() } },
    keyFile: path.join(os.homedir(), '.mark5', 'khoa-ky-cap-nhat.pem'),
    publicKey: fs.readFileSync(path.join(root, 'electron', 'update-key.pub'), 'utf8'),
  });
  console.log(`Đã đóng và ký bản ${done.version}\n${done.setup}\n${done.manifest}`);
}
