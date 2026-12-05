import { api } from './common.js'

const labels = {
  family: 'По эволюциям',
  dex: 'По номеру Pokédex',
  thematic: 'По тематическим группам',
}
const targetStates = {
  collected: 'В коллекции',
  wanted: 'Ищу',
  uncollected: 'Пустой карман',
  unconfirmed: 'Карта не подтверждена',
  catalog_unavailable: 'Каталог карт недоступен',
}
const defaultAlbum = { name: '', sheet_count: 20, sides: 2, rows: 3, cols: 3 }
const format = new Intl.NumberFormat('ru-RU')

function node(tag, attrs = {}, ...children) {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) element.setAttribute(key, value)
  }
  element.append(...children)
  return element
}

function button(label, onClick, attrs = {}) {
  const element = node('button', { type: 'button', ...attrs }, label)
  element.addEventListener('click', onClick)
  return element
}

function stylesheet() {
  if (!document.getElementById('binder-styles')) {
    document.head.append(node('link', {
      id: 'binder-styles',
      rel: 'stylesheet',
      href: new URL('./binder.css', import.meta.url),
    }))
  }
}

function field(title, control) {
  return node('label', {}, node('span', {}, title), control)
}

function fieldNumber(key, title, value, max) {
  return field(title, node('input', { type: 'number', name: key, min: 1, max, value, required: '' }))
}

function targetName(target) {
  const form = target.form_name || target.form
  return form ? `${target.name} · ${form}` : target.name
}

function printId(target) {
  return target.preferred_print_id || target.owned_prints?.[0]?.printing_id
    || target.owned_art?.[0]?.printing_id || target.printing_id || target.card_ids?.[0]
}

function cardImage(target) {
  const printing = printId(target)
  if (!printing) return null
  const art = node('img', {
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    src: `./api/catalog/image?printing_id=${encodeURIComponent(printing)}`,
  })
  art.addEventListener('error', () => art.remove(), { once: true })
  return art
}

function stateOf(target) {
  if (targetStates[target.status]) return target.status
  if (target.collected) return 'collected'
  if (target.known_card === false) return 'unconfirmed'
  return target.favorite ? 'wanted' : 'uncollected'
}

function pocket(slot, inspect) {
  const address = `Ряд ${slot.row}, карман ${slot.col}`
  const target = slot.target
  if (!target) {
    return node('li', { class: 'binder-pocket binder-pocket-empty' },
      button('Свободно', inspect, { 'aria-label': `${address}, свободно` }))
  }
  const state = stateOf(target)
  const name = targetName(target)
  const number = node('span', { class: 'binder-dex-number' }, `№ ${String(target.dex_number ?? target.species_id).padStart(4, '0')}`)
  const select = button(name, inspect, { title:name, 'aria-label': `${address}, ${name}, ${targetStates[state]}` })
  select.replaceChildren(number, node('strong', {}, name), node('small', {}, targetStates[state]))
  const art = cardImage(target)
  if (art) select.prepend(art)
  return node('li', { class: `binder-pocket binder-pocket-${state}` }, select)
}

function pageView(page, inspect) {
  const grid = node('ol', {
    class: 'binder-pocket-grid',
    style: `--pocket-columns:${page.cols}`,
  }, ...page.slots.map(slot => pocket(slot, () => inspect(page, slot))))
  const pockets = node('div', {
    class: 'binder-pocket-viewport',
    tabindex: page.cols > 4 ? 0 : undefined,
    role: page.cols > 4 ? 'region' : undefined,
    'aria-label': page.cols > 4 ? `Карманов в ряду: ${page.cols}. Область можно прокрутить.` : undefined,
  }, grid)
  return node('section', { class: `binder-page binder-page-${page.side}`, 'aria-label': `Страница ${page.number}` },
    node('header', {}, node('h2', {}, `Страница ${page.number}`), node('span', {}, `Лист ${page.sheet}`)), pockets)
}

export async function renderBinder(main) {
  stylesheet()
  const shell = node('section', { class: 'binder-screen', 'aria-labelledby': 'binder-title' })
  const feedback = node('p', { class: 'binder-feedback', role: 'status' }, 'Открываем альбомы…')
  const config = node('details', { class: 'binder-config' }, node('summary', {}, 'Настройки раскладки'))
  const view = node('div', { class: 'binder-view' })
  const details = node('dialog', { class: 'binder-pocket-dialog', 'aria-labelledby': 'binder-pocket-title' })
  const heading = node('header', { class:'binder-heading' }, node('h1', { id:'binder-title' }, 'Альбомы'), config)
  shell.append(heading, feedback, view, details)
  config.hidden = true
  main.replaceChildren(shell)

  let albums = []
  let layout
  let mode = 'family'
  let activeAlbum = 0
  let activeSpread = 0
  let enlargedPage = null
  let preview = false
  let previewKey = null
  let busy = false
  let nextAlbum = 1

  function setStatus(message, failed = false) {
    feedback.textContent = message
    feedback.classList.toggle('binder-feedback-error', failed)
  }

  function inspect(album, page, slot) {
    const target = slot.target
    const name = target ? targetName(target) : 'Свободный карман'
    const address = `${album.name} · страница ${page.number} · ряд ${slot.row}, карман ${slot.col}`
    const close = button('Закрыть', () => details.close(), { autofocus: '' })
    details.replaceChildren(node('h2', { id: 'binder-pocket-title' }, name), node('p', {}, address))
    if (target) {
      const art = cardImage(target)
      if (art) details.append(art)
      details.append(node('p', {}, targetStates[stateOf(target)]))
    }
    details.append(close)
    details.showModal()
  }

  function showOverflow() {
    if (!layout?.overflow.length) return
    view.append(node('details', { class: 'binder-overflow' },
      node('summary', {}, `Не поместилось · ${format.format(layout.overflow.length)}`),
      node('ul', {}, ...layout.overflow.map(target => node('li', {},
        `№ ${target.dex_number ?? target.species_id} · ${targetName(target)}`)))))
  }

  function drawLayout(restoreFocus) {
    view.replaceChildren()
    const counts = layout?.counts
    if (!counts || !layout.albums.length) {
      const sheet = () => node('div', {class:'pocket-sheet'},
        ...Array.from({length:9}, () => node('i', {})))
      view.append(node('section', {class:'binder-intro'},
        node('div', {class:'binder-intro-text'}, node('h2', {}, 'Первый альбом'),
          node('p', {}, 'Выбери размер листа. Покедекс займёт карманы по порядку, а для недостающих карт останутся места.'),
          button('Настроить альбом', () => {
            config.open = true
            if (!albums.length) config.querySelector('[data-add-album]')?.click()
            const first = config.querySelector('fieldset input') || config.querySelector('select')
            first?.focus()
            config.scrollIntoView({block:'nearest'})
          }, {class:'binder-primary'})),
        node('div', {class:'pocket-illustration','aria-hidden':'true'}, sheet(), sheet())))
      showOverflow()
      return
    }

    const curr = layout.albums[activeAlbum]
    const spread = curr.spreads[activeSpread]
    const status = preview ? 'Предпросмотр' : 'Сохранённая раскладка'
    const position = spread.pages.length === 1 ? `Страница ${spread.pages[0]}` : `Страницы ${spread.pages.join('–')}`
    const albumSelect = node('select', { 'aria-label': 'Альбом', 'data-control': 'album' },
      ...layout.albums.map((album, index) => node('option', {
        value: index,
        selected: index === activeAlbum ? '' : undefined,
      }, album.name)))
    albumSelect.addEventListener('change', () => {
      activeAlbum = Number(albumSelect.value)
      activeSpread = 0
      enlargedPage = null
      drawLayout('album')
    })
    const spreadSelect = node('select', { 'aria-label': 'Открытые страницы', 'data-control': 'spread' },
      ...curr.spreads.map((item, index) => node('option', {
        value: index,
        selected: index === activeSpread ? '' : undefined,
      }, item.pages.length === 1 ? `Страница ${item.pages[0]}` : `Страницы ${item.pages.join('–')}`)))
    spreadSelect.addEventListener('change', () => {
      activeSpread = Number(spreadSelect.value)
      enlargedPage = null
      drawLayout('spread')
    })
    const turn = (step, control) => {
      enlargedPage = null
      activeSpread += step
      drawLayout(control)
    }
    const navigation = node('div', { class: 'binder-pagination' },
      button('Назад', () => turn(-1, 'previous'), {
        'data-control': 'previous',
        disabled: !activeSpread ? '' : undefined,
      }),
      spreadSelect,
      button('Дальше', () => turn(1, 'next'), {
        'data-control': 'next',
        disabled: activeSpread === curr.spreads.length - 1 ? '' : undefined,
      }))
    const facing = spread.pages.length === 2
    const zoomed = facing && spread.pages.includes(enlargedPage)
    const pages = zoomed ? [enlargedPage] : spread.pages
    const zoomControls = node('div', { class: 'binder-zoom', role: 'group', 'aria-label': 'Масштаб страниц' })
    if (facing) {
      for (const [number, label] of [[null, 'Разворот'], ...spread.pages.map(n => [n, 'Стр. ' + n])]) {
        const control = number ? 'side-' + number : 'overview'
        zoomControls.append(button(label, () => {
          enlargedPage = number
          drawLayout(control)
        }, { 'data-control': control, 'aria-pressed': String(number === (zoomed ? enlargedPage : null)) }))
      }
    }
    const book = node('div', {
      class: 'binder-book' + (pages.length === 1 ? ' binder-book-single' : ' binder-facing'),
      'aria-label': zoomed ? 'Страница ' + enlargedPage : position,
      style: '--spread-ratio:' + (pages.length * curr.cols / curr.rows * 63 / 88),
    }, ...pages.map(number => pageView(curr.pages[number - 1], (page, slot) => inspect(curr, page, slot))))
    view.append(node('div', { class: 'binder-toolbar' },
      field('Альбом', albumSelect),
      node('div', { class: 'binder-layout-summary' },
        node('strong', {}, status),
        node('span', {}, `${format.format(counts.placed)} из ${format.format(counts.targets)} целей · ${format.format(counts.capacity)} карманов`))),
    node('div', {class:'binder-turnbar'}, navigation, zoomControls), book)
    showOverflow()
    if (restoreFocus) {
      const control = view.querySelector(`[data-control="${restoreFocus}"]`)
      const focus = control?.disabled ? spreadSelect : control
      focus?.focus({ preventScroll: true })
    }
  }

  function drawConfig() {
    const form = node('form', { class: 'binder-form' })
    const select = node('select', { name: 'mode' },
      ...Object.entries(labels).map(([id, label]) => node('option', {
        value: id,
        selected: id === mode ? '' : undefined,
      }, label)))
    form.append(field('Порядок карточек', select))
    const rows = node('div', { class: 'binder-config-list' })
    const actions = node('div', { class: 'binder-actions' })

    function snapshot() {
      mode = select.value
      albums = [...rows.children].map((row, index) => {
        const input = key => row.querySelector(`[name="${key}"]`).value
        return {
          id: albums[index].id,
          name: input('name').trim(),
          sheet_count: Number(input('sheet_count')),
          sides: Number(input('sides')),
          rows: Number(input('rows')),
          cols: Number(input('cols')),
        }
      })
    }

    albums.forEach((album, index) => {
      const title = `Альбом ${index + 1}`
      const sideSelect = node('select', { name: 'sides' },
        node('option', { value: 2, selected: album.sides === 2 ? '' : undefined }, 'Две'),
        node('option', { value: 1, selected: album.sides === 1 ? '' : undefined }, 'Одна'))
      const row = node('fieldset', {},
        node('legend', {}, title),
        field('Название', node('input', { type: 'text', name: 'name', maxlength: 100, value: album.name })),
        fieldNumber('sheet_count', 'Листов', album.sheet_count, 200),
        field('Сторон листа', sideSelect),
        fieldNumber('rows', 'Рядов', album.rows, 10),
        fieldNumber('cols', 'Колонок', album.cols, 10),
        button('Убрать из раскладки', () => {
          snapshot()
          albums.splice(index, 1)
          previewKey = null
          drawConfig()
          config.querySelector('[data-add-album]').focus()
        }, { 'aria-label': `Убрать из раскладки: ${album.name || title}` }))
      rows.append(row)
    })

    const submit = node('button', { type: 'submit', class: 'binder-primary' }, 'Открыть предпросмотр')
    const save = button('Сохранить раскладку', () => apply(true))
    save.disabled = !previewKey
    const dirty = () => {
      previewKey = null
      if (preview) setStatus('Параметры изменились. Открой новый предпросмотр перед сохранением.')
      save.disabled = true
    }
    form.addEventListener('input', dirty)
    const add = button('Добавить альбом', () => {
      snapshot()
      let id
      do { id = `album-${nextAlbum++}` } while (albums.some(album => album.id === id))
      albums.push({ ...defaultAlbum, id, name: `Альбом ${albums.length + 1}` })
      previewKey = null
      drawConfig()
      config.querySelector('fieldset:last-child input')?.focus()
    }, { 'data-add-album': '' })
    actions.append(add, submit, save)
    form.append(rows, actions)
    form.addEventListener('submit', event => {
      event.preventDefault()
      apply(false)
    })
    async function apply(keep) {
      if (busy || !form.reportValidity() || (keep && save.disabled)) return
      snapshot()
      busy = true
      if (!keep) previewKey = null
      for (const input of form.elements) input.disabled = true
      setStatus(keep ? 'Сохраняем раскладку…' : 'Считаем раскладку…')
      try {
        const path = keep ? '/api/binder/save' : '/api/binder/preview'
        const body = keep ? { albums, mode, preview_key: previewKey } : { albums, mode }
        const generated = await api(path, { method: 'POST', body })
        layout = generated.layout
        previewKey = keep ? null : generated.preview_key || null
        activeAlbum = 0
        activeSpread = 0
        preview = !keep
        drawLayout()
        if (keep || previewKey) setStatus(keep ? 'Раскладка сохранена.' : 'Предпросмотр готов.')
        else setStatus('Предпросмотр без ключа сохранения. Открой его заново.', true)
      } catch (error) {
        if (keep && error.status === 409) {
          previewKey = null
          setStatus('Параметры коллекции обновились. Открой новый предпросмотр перед сохранением.', true)
        } else {
          setStatus(error.message || 'Не удалось построить раскладку. Попробуй ещё раз.', true)
        }
      } finally {
        busy = false
        drawConfig()
        config.querySelector('.binder-primary')?.focus()
      }
    }

    config.querySelector('form')?.remove()
    config.append(form)
  }

  try {
    const saved = await api('/api/binder')
    albums = saved.albums || []
    mode = saved.mode || 'family'
    layout = saved.layout
    config.hidden = false
    config.open = false
    setStatus('')
    drawConfig()
    drawLayout()
  } catch (error) {
    setStatus(error.message || 'Не удалось загрузить альбомы.', true)
    feedback.after(button('Повторить', () => renderBinder(main)))
  }
}
