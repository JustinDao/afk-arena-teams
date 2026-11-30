import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const targetPath = resolve('src/environments/environment.ts');
const supabaseUrl = process.env.SUPABASE_URL?.trim();
const supabaseKey = process.env.SUPABASE_KEY?.trim();

if (supabaseUrl && supabaseKey) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const content = `export const environment = {\n  supabaseUrl: ${JSON.stringify(supabaseUrl)},\n  supabaseKey: ${JSON.stringify(supabaseKey)},\n};\n`;
  writeFileSync(targetPath, content, 'utf8');
  console.log('Generated src/environments/environment.ts from environment variables.');
} else if (existsSync(targetPath)) {
  console.log('Using existing local src/environments/environment.ts.');
} else if (process.env.VERCEL || process.env.CI) {
  console.error('Missing SUPABASE_URL or SUPABASE_KEY environment variables for Vercel build.');
  process.exit(1);
} else {
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, "export const environment = {\n  supabaseUrl: '',\n  supabaseKey: '',\n};\n", 'utf8');
  console.log('Generated empty src/environments/environment.ts (sample mode).');
}
