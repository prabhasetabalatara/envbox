#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { scryptSync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { parseEnv } from 'node:util'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CONFIG = join(homedir(), '.envbox.json')
const HELP = `envbox setup <url>
envbox push <proyek> [-m "pesan"]
envbox pull <proyek>[@versi]
envbox run <proyek>[@versi] -- <perintah>
envbox list
envbox log <proyek>
envbox example
Opsi: --server <url>`

class Fail extends Error {}
const fail = (m) => { throw new Fail(m) }

const argv = process.argv.slice(2)
const dash = argv.indexOf('--')
const command = dash < 0 ? [] : argv.splice(dash).slice(1)
function option(flag) {
  const i = argv.indexOf(flag)
  if (i < 0) return
  const [, value] = argv.splice(i, 2)
  return value ?? fail(`${flag} butuh nilai`)
}

function checkUrl(url) {
  const u = new URL(url)
  const local = ['localhost', '127.0.0.1'].includes(u.hostname)
  if (u.protocol !== 'https:' && !local) fail('Server harus https')
  return url.replace(/\/+$/, '')
}

// Password dibaca tanpa ditampilkan. ENVBOX_PASSWORD hanya untuk otomatisasi.
function askPassword() {
  if (process.env.ENVBOX_PASSWORD) return process.env.ENVBOX_PASSWORD
  if (!process.stdin.isTTY) fail('Butuh terminal interaktif untuk password')
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true })
    process.stderr.write('Password: ')
    rl._writeToOutput = () => {}
    rl.on('SIGINT', () => process.exit(130))
    rl.question('', (answer) => { rl.close(); process.stderr.write('\n'); resolve(answer) })
  })
}

function confirm(question) {
  if (!process.stdin.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  return new Promise((resolve) => rl.question(`${question} (y/N) `, (a) => {
    rl.close()
    resolve(a.trim().toLowerCase() === 'y')
  }))
}

const derive = (password, salt) => scryptSync(password, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 2 ** 26 })

function encrypt(text, password, name) {
  const salt = randomBytes(16), iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', derive(password, Buffer.concat([Buffer.from('enc'), salt])), iv)
  c.setAAD(Buffer.from(name))
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
  return Buffer.concat([salt, iv, c.getAuthTag(), data]).toString('base64')
}

function decrypt(blob, password, name) {
  const b = Buffer.from(blob, 'base64')
  const key = derive(password, Buffer.concat([Buffer.from('enc'), b.subarray(0, 16)]))
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(16, 28), { authTagLength: 16 })
  d.setAAD(Buffer.from(name))
  d.setAuthTag(b.subarray(28, 44))
  try {
    return Buffer.concat([d.update(b.subarray(44)), d.final()]).toString('utf8')
  } catch {
    fail('Gagal dekripsi: password salah atau data rusak')
  }
}

async function connect(server) {
  const url = server ?? (existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')).server : null)
  if (!url) fail('Belum ada server. Jalankan: envbox setup <url>')
  const base = checkUrl(url)
  const password = await askPassword()
  const token = derive(password, 'envbox-auth-v1').toString('hex')
  const api = async (path, body) => {
    const res = await fetch(`${base}/api/envbox/projects${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
    })
    if (res.status === 401) fail('Password ditolak server')
    if (res.status === 404) fail('Proyek atau versi tidak ditemukan')
    if (!res.ok) fail(`Server error ${res.status}`)
    return res.json()
  }
  return { api, password }
}

const date = (d) => new Date(d).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })

async function main() {
  const server = option('--server')
  const message = option('-m') ?? ''
  const [cmd, target] = argv

  if (!cmd || cmd === 'help' || cmd === '--help') return console.log(HELP)

  if (cmd === 'setup') {
    if (!target) fail('Contoh: envbox setup https://catatanmu.web.id')
    writeFileSync(CONFIG, JSON.stringify({ server: checkUrl(target) }), { mode: 0o600 })
    return console.log('Server disimpan')
  }

  if (cmd === 'example') {
    if (!existsSync('.env')) fail('.env tidak ditemukan')
    const keys = Object.keys(parseEnv(readFileSync('.env', 'utf8')))
    if (existsSync('.env.example') && !(await confirm('Timpa .env.example?'))) fail('Dibatalkan')
    writeFileSync('.env.example', keys.map((k) => `${k}=\n`).join(''))
    return console.log(`.env.example dibuat (${keys.length} variabel)`)
  }

  if (!['push', 'pull', 'run', 'log', 'list'].includes(cmd)) fail(HELP)

  if (cmd === 'list') {
    const { api } = await connect(server)
    for (const p of await api('')) console.log(`${p.name}  v${p.version}  ${date(p.updatedAt)}`)
    return
  }

  const [, name, version] = /^([\w.\/-]+)(?:@(\d+))?$/.exec(target ?? '') ?? []
  if (!name || name.startsWith('.')) fail('Nama proyek tidak valid')
  const path = `/${encodeURIComponent(name)}`

  // Cek input sebelum meminta password
  if (cmd === 'push' && !existsSync('.env')) fail('.env tidak ditemukan')
  if (cmd === 'run' && !command.length) fail('Contoh: envbox run proyek-a -- npm run dev')

  const { api, password } = await connect(server)

  if (cmd === 'log') {
    const rows = await api(path)
    for (const r of rows.sort((a, b) => b.version - a.version)) {
      console.log(`v${r.version}  ${date(r.createdAt)}  ${r.message || '-'}`)
    }
    return
  }

  if (cmd === 'push') {
    const blob = encrypt(readFileSync('.env', 'utf8'), password, name)
    const saved = await api(path, { message, blob })
    return console.log(`${name} tersimpan sebagai v${saved.version}`)
  }

  const row = await api(`${path}/${version ?? 'latest'}`)
  const text = decrypt(row.blob, password, name)

  if (cmd === 'pull') {
    const differs = existsSync('.env') && readFileSync('.env', 'utf8') !== text
    if (differs && !(await confirm('.env berbeda, timpa?'))) fail('Dibatalkan')
    writeFileSync('.env', text, { mode: 0o600 })
    return console.log(`.env diisi dari ${name} v${row.version}`)
  }

  const env = { ...process.env, ...parseEnv(text) }
  delete env.ENVBOX_PASSWORD
  const child = spawn(command[0], command.slice(1), { env, stdio: 'inherit', shell: process.platform === 'win32' })
  child.on('error', (e) => { console.error(e.message); process.exitCode = 1 })
  child.on('exit', (code) => { process.exitCode = code ?? 1 })
}

main().catch((e) => {
  console.error(e instanceof Fail ? e.message : `Gagal: ${e.message}`)
  process.exitCode = 1
})
