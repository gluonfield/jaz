import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function run(command: string, args: string[], cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function buildDictation() {
  const crateDir = resolve(root, 'native/dictation')
  run('cargo', ['build', '--release'], crateDir)
  const binaryName = process.platform === 'win32' ? 'jaz-dictation.exe' : 'jaz-dictation'
  const built = resolve(crateDir, 'target/release', binaryName)
  const dest = resolve(root, 'resources/bin', binaryName)
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(built, dest)
}

function compileSwift(output: string, ...args: string[]) {
  mkdirSync(resolve(root, dirname(output)), { recursive: true })
  run('xcrun', [
    'swiftc', '-parse-as-library', '-O', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos13.0`,
    ...args,
    '-o', output,
  ])
}

buildDictation()

if (process.platform === 'darwin') {
  compileSwift('resources/macos/jaz-notch', 'native/notch/main.swift')
  compileSwift('resources/macos/jaz-keychain', 'native/keychain/main.swift')
}
