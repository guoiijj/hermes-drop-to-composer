/**
 * drop-to-composer — 把文件从资源管理器 / Finder 拖到 Hermes 桌面端窗口的任意位置，
 * 松手即把文件放进当前输入框，生成 @file: / @folder: 芯片（和官方拖放同一套芯片）。
 *
 * 做法：在 window 捕获阶段接管所有「文件」拖放（preventDefault + stopPropagation），
 * 核心的拖放管线因此收不到这次拖拽 —— 一次拖拽只会产生一份结果，也不会和核心
 * 的浮层打架。应用内部的拖拽（项目树 / 行号，走 application/x-hermes-paths）不受影响。
 *
 * 只允许 import '@hermes/plugin-sdk' / 'react' / 'react/jsx-runtime'。
 */

import { haptic, host } from '@hermes/plugin-sdk'

const ID = 'drop-to-composer'

const OVERLAY_ATTR = 'data-drop-to-composer-overlay'

/** 兜底插入用：可见富文本输入框的 slot。只有 SDK 通道不可用时才碰 DOM。 */
const COMPOSER_EDITOR_SELECTOR = '[data-slot="composer-rich-input"]'

let depth = 0
let overlay = null
let overlayLabel = null
/** 由 register() 换成 ctx.i18n.t —— 模块顶层拿不到 ctx。 */
let translate = key => key

/* ------------------------------------------------------------------ refs */

function needsQuoting(value) {
  return /[\s()[\]{}<>"'`]/.test(value)
}

/** 与核心 formatRefValue 完全一致的引用值包裹规则（否则芯片解析不出来）。 */
function quoteRefValue(value) {
  if (!needsQuoting(value)) {
    return value
  }

  if (!value.includes('`')) {
    return '`' + value + '`'
  }

  if (!value.includes('"')) {
    return '"' + value + '"'
  }

  if (!value.includes("'")) {
    return "'" + value + "'"
  }

  return value
}

function toRef(path, isDirectory) {
  return '@' + (isDirectory ? 'folder' : 'file') + ':' + quoteRefValue(path)
}

/* ------------------------------------------------------------------ drags */

function dragHasFiles(dataTransfer) {
  if (!dataTransfer) {
    return false
  }

  const types = Array.from(dataTransfer.types || [])

  return types.includes('Files') || types.includes('text/uri-list')
}

function dragFileCount(dataTransfer) {
  try {
    const items = Array.from(dataTransfer.items || []).filter(item => item.kind === 'file')

    if (items.length) {
      return items.length
    }
  } catch {
    // DataTransfer 在事件结束后会失效；计数失败就退回 1。
  }

  try {
    return dataTransfer.files.length || 1
  } catch {
    return 1
  }
}

/** drop 期间同步读取每个条目的目录标记（事件结束后 webkitGetAsEntry 失效）。
 *  以条目名为键 —— `dataTransfer.items` 里混着非文件项时，下标和 `files`
 *  对不上，按名字查才准。 */
function readDirectoryFlags(transfer) {
  const flags = new Map()
  let items = []

  try {
    items = Array.from(transfer.items || [])
  } catch {
    return flags
  }

  for (const item of items) {
    if (item.kind !== 'file') {
      continue
    }

    try {
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null

      if (entry && entry.name) {
        flags.set(entry.name, entry.isDirectory === true)
      }
    } catch {
      // 拿不到 entry 就当文件处理。
    }
  }

  return flags
}

function firstUri(transfer) {
  let raw = ''

  try {
    raw = transfer.getData('text/uri-list') || ''
  } catch {
    return ''
  }

  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line && !line.startsWith('#')) || ''
}

/** 文件句柄 → 本机绝对路径。新版 Electron 只认 webUtils，老版才有 file.path。 */
function resolveFilePath(file) {
  try {
    const api = window.hermesDesktop

    if (api && typeof api.getPathForFile === 'function') {
      const path = api.getPathForFile(file)

      if (path) {
        return path
      }
    }
  } catch {
    // 落到 file.path 兜底。
  }

  return typeof file.path === 'string' ? file.path : ''
}

/** 兜底：SDK 落不进去时，直接往可见的富文本输入框里插入（芯片由核心重建）。 */
function insertViaDom(text) {
  try {
    const editors = Array.from(document.querySelectorAll(COMPOSER_EDITOR_SELECTOR))
    const editor = editors.find(node => node.isConnected && node.getClientRects().length > 0)

    if (!editor) {
      return false
    }

    editor.focus({ preventScroll: true })

    const selection = window.getSelection()
    const range = document.createRange()

    range.selectNodeContents(editor)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)

    return document.execCommand('insertText', false, text)
  } catch {
    return false
  }
}

async function insertRefs(refs) {
  const text = refs.join(' ')
  const composer = host && host.composer

  if (!composer || typeof composer.insertText !== 'function') {
    return insertViaDom(text)
  }

  let ok = false

  try {
    ok = await composer.insertText(null, text, { mode: 'inline' })
  } catch {
    ok = false
  }

  if (!ok) {
    try {
      // 用户还没点过任何输入框：退到"新会话"草稿。
      ok = await composer.insertText('new', text, { mode: 'inline' })
    } catch {
      ok = false
    }
  }

  if (!ok) {
    insertViaDom(text)
  }

  return ok
}

/* ---------------------------------------------------------------- overlay */

function ensureOverlay() {
  if (overlay && overlay.isConnected) {
    return
  }

  overlay = document.createElement('div')
  overlay.setAttribute(OVERLAY_ATTR, '')
  overlay.style.cssText = [
    'position:fixed',
    'top:14px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:2147483000',
    'display:none',
    'align-items:center',
    'gap:8px',
    'max-width:min(520px,80vw)',
    'padding:8px 14px',
    'border-radius:10px',
    'border:1px solid var(--ui-stroke-secondary)',
    'background:var(--ui-surface-background)',
    'color:var(--ui-text-primary)',
    'font-size:12.5px',
    'line-height:1.25',
    'pointer-events:none',
    'white-space:nowrap',
    'overflow:hidden'
  ].join(';')

  const icon = document.createElement('span')
  icon.setAttribute('aria-hidden', 'true')
  icon.style.cssText = 'display:inline-flex;flex:none;color:var(--ui-accent)'
  icon.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7"/><path d="M5 6.8 8 9.8l3-3"/><path d="M2.5 11.5v1.2c0 .6.5 1 1 1h9c.6 0 1-.4 1-1v-1.2"/></svg>'

  overlayLabel = document.createElement('span')
  overlayLabel.style.cssText = 'overflow:hidden;text-overflow:ellipsis'

  overlay.append(icon, overlayLabel)
  document.body.appendChild(overlay)
}

function showOverlay(label) {
  ensureOverlay()

  if (overlayLabel.textContent !== label) {
    overlayLabel.textContent = label
  }

  overlay.style.display = 'inline-flex'
}

function dimOverlay() {
  if (overlay) {
    overlay.style.display = 'none'
  }
}

function hideOverlay() {
  depth = 0
  dimOverlay()
}

function paintOverlay(event) {
  const count = dragFileCount(event.dataTransfer)

  showOverlay(translate(count > 1 ? 'dropMany' : 'dropOne', count))
}

/* ------------------------------------------------------------------- drop */

async function handleDrop(event) {
  if (!dragHasFiles(event.dataTransfer)) {
    return
  }

  hideOverlay()

  const transfer = event.dataTransfer
  const files = Array.from(transfer.files || [])
  const directoryFlags = readDirectoryFlags(transfer)

  const refs = []

  files.forEach(file => {
    const path = resolveFilePath(file)

    if (path) {
      refs.push(toRef(path, directoryFlags.get(file.name) === true))
    }
  })

  if (!refs.length) {
    const link = firstUri(transfer)

    if (link) {
      refs.push('@url:' + quoteRefValue(link))
    }
  }

  if (!refs.length) {
    return
  }

  // 接管这次拖拽：核心的拖放处理不再运行，避免一个文件落两份。
  event.preventDefault()
  event.stopPropagation()

  let ok = false

  try {
    ok = await insertRefs(refs)
  } catch {
    ok = false
  }

  if (ok) {
    haptic('tap')
  } else {
    host.notify({ kind: 'warning', message: translate('failed') })
  }
}

export default {
  id: ID,
  name: 'Drop to Composer',
  register(ctx) {
    ctx.i18n.register({
      en: {
        dropOne: 'Drop to add 1 file to the composer',
        dropMany: count => `Drop to add ${count} files to the composer`,
        failed: 'Could not insert the dropped file into the composer.'
      },
      zh: {
        dropOne: '松开即可把 1 个文件加入输入框',
        dropMany: count => `松开即可把 ${count} 个文件加入输入框`,
        failed: '拖进来的文件没能放进输入框，请先点一下输入框再试。'
      },
      'zh-hant': {
        dropOne: '放開即可把 1 個檔案加入輸入框',
        dropMany: count => `放開即可把 ${count} 個檔案加入輸入框`,
        failed: '拖進來的檔案沒能放進輸入框，請先點一下輸入框再試。'
      }
    })

    translate = (key, ...args) => ctx.i18n.t(key, ...args)

    const onDragEnter = event => {
      if (!dragHasFiles(event.dataTransfer)) {
        return
      }

      depth += 1
      paintOverlay(event)
    }

    const onDragOver = event => {
      if (!dragHasFiles(event.dataTransfer)) {
        return
      }

      // 整个窗口都要接住：既允许落下，也让核心自己的拖放 UI 让位。
      event.preventDefault()
      event.stopPropagation()

      try {
        event.dataTransfer.dropEffect = 'copy'
      } catch {
        // 某些平台只读。
      }

      paintOverlay(event)
    }

    const onDragLeave = event => {
      if (!dragHasFiles(event.dataTransfer)) {
        return
      }

      depth = Math.max(0, depth - 1)

      if (depth === 0) {
        dimOverlay()
      }
    }

    const add = (type, handler) => {
      window.addEventListener(type, handler, true)
      ctx.onDispose(() => window.removeEventListener(type, handler, true))
    }

    add('dragenter', onDragEnter)
    add('dragover', onDragOver)
    add('dragleave', onDragLeave)
    add('drop', event => void handleDrop(event))
    add('dragend', hideOverlay)

    ctx.onDispose(() => {
      if (overlay) {
        overlay.remove()
        overlay = null
        overlayLabel = null
      }
    })
  }
}
