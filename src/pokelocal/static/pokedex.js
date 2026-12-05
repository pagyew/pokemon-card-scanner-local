import { api, el, langName, showDialog } from './common.js'

const categories = {
  base: 'Основная форма',
  regional: 'Региональные',
  alternate: 'Альтернативные',
  cosmetic: 'Узоры и окрасы',
  costume: 'Костюмы',
  mega: 'Мегаэволюции',
  primal: 'Первобытные',
  gigantamax: 'Гигантамакс',
  battle: 'Боевые и игровые',
}
const profileNames = {
  species: 'Одна цель на вид',
  visual: 'Заметные формы',
  all: 'Все формы и окрасы',
}
const typeNames = {
  normal: 'Обычный', fire: 'Огонь', water: 'Вода', electric: 'Электричество', grass: 'Трава',
  ice: 'Лёд', fighting: 'Боевой', poison: 'Яд', ground: 'Земля', flying: 'Полёт',
  psychic: 'Психический', bug: 'Насекомое', rock: 'Камень', ghost: 'Призрак',
  dragon: 'Дракон', dark: 'Тёмный', steel: 'Сталь', fairy: 'Фея',
}
const timeNames = { day: 'днём', night: 'ночью', dusk: 'в сумерках' }
const statusText = {
  collected: 'В коллекции',
  wanted: 'Ищу',
  uncollected: 'Можно собрать',
  unconfirmed: 'Карта не подтверждена',
  catalog_unavailable: 'Каталог карт недоступен',
}
const PAGE_SIZE = 24
const nfmt = new Intl.NumberFormat('ru-RU')
const plural = new Intl.PluralRules('ru-RU')
const numberOfTargets = n => `${nfmt.format(n)} ${{ one: 'цель', few: 'цели' }[plural.select(n)] || 'целей'}`

function button(text, fn, attrs = {}) {
  return el('button', { type: 'button', onclick: fn, ...attrs }, text)
}

function label(title, input) {
  return el('label', { class: 'dex-field' }, el('span', {}, title), input)
}

function check(title, checked, onChange, attrs = {}) {
  return el('label', { class: 'check' },
    el('input', { type: 'checkbox', checked, onchange: e => onChange(e.target.checked), ...attrs }), title)
}

function numberOf(item) {
  return String(item.dex_number ?? item.species_id).padStart(4, '0')
}

function imageOf(target) {
  const printing = target?.preferred_print_id || target?.owned_prints?.[0]?.printing_id
    || target?.owned_art?.[0]?.printing_id || target?.card_ids?.[0]
  if (!printing) return null
  const image = el('img', { alt: '', loading: 'lazy', decoding: 'async',
    src: '/api/catalog/image?printing_id=' + encodeURIComponent(printing) })
  image.addEventListener('error', () => image.remove(), { once: true })
  return image
}

function speciesQuery(species, query) {
  if (!query) return true
  const digits = query.replace(/^#|^№\s*/u, '')
  if (/^\d+$/.test(digits)) return numberOf(species).startsWith(digits.padStart(4, '0'))
    || String(species.dex_number).startsWith(String(Number(digits)))
  return [species.name, ...Object.values(species.names || {}), ...species.forms.map(form => form.name)]
    .some(name => name.toLowerCase().includes(query))
}

function printingName(printing) {
  return [printing.name, printing.set_name, printing.number, langName(printing.language),
    printing.finish || printing.variant].filter(value => typeof value === 'string' && value).join(' · ')
}

function stylesheet() {
  if (document.getElementById('pokedex-styles')) return
  document.head.append(el('link', { id: 'pokedex-styles', rel: 'stylesheet', href: new URL('./pokedex.css', import.meta.url) }))
}

export async function renderPokedex(main) {
  stylesheet()
  const shell = el('section', { class: 'dex-screen', 'aria-labelledby': 'dex-heading' })
  const notice = el('p', { class: 'dex-notice', role: 'status' }, 'Открываем Pokédex…')
  const settingsPanel = el('details', { class: 'dex-panel' }, el('summary', {}, 'Правила коллекции'))
  const themePanel = el('details', { class: 'dex-panel' }, el('summary', {}, 'Тематические группы'))
  const content = el('div', { class: 'dex-content' })
  const heading = el('div', {class:'dex-titlebar'}, el('h1', { id: 'dex-heading' }, 'Покедекс'))
  const rules = el('div', {class:'dex-rulebar'}, settingsPanel, themePanel)
  shell.append(heading, notice, content)
  settingsPanel.hidden = themePanel.hidden = true
  main.replaceChildren(shell)

  let state
  let query = ''
  let page = 0
  let status = ''
  let profileId
  let activeTargets = new Map()
  let saving = false

  const search = el('input', { type: 'search', placeholder: 'Имя или номер', 'aria-label': 'Найти покемона' })
  const filter = el('select', { 'aria-label': 'Статус коллекции' },
    el('option', { value: '' }, 'Все виды'),
    ...Object.entries(statusText)
      .filter(([id]) => id !== 'catalog_unavailable')
      .map(([id, name]) => el('option', { value: id }, name)))
  const counts = el('section', { class: 'dex-counts', 'aria-label': 'Прогресс коллекции' })
  const list = el('div', { class: 'dex-results', 'aria-live': 'polite' })
  const pageControls = el('nav', { class: 'dex-pagination', 'aria-label': 'Страницы списка' })
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); page = 0; drawList() })
  filter.addEventListener('change', () => { status = filter.value; page = 0; drawList() })
  content.append(counts, rules, el('div', { class: 'dex-search' }, search, filter), list, pageControls)
  content.hidden = true

  function setNotice(message, error = false) {
    notice.textContent = message
    notice.classList.toggle('dex-error', error)
  }

  function indexState(value) {
    state = value
    activeTargets = new Map()
    for (const target of state.targets) {
      if (!activeTargets.has(target.species_id)) activeTargets.set(target.species_id, [])
      activeTargets.get(target.species_id).push(target)
    }
  }

  async function save(change, focus) {
    if (saving) return
    saving = true
    const base = structuredClone(state.settings)
    change(base)
    setNotice('Сохраняем настройки…')
    const controls = [...shell.querySelectorAll('input, select, button'),
      ...document.querySelectorAll('#modal-content input, #modal-content select, #modal-content button')]
      .filter(control => !control.disabled)
    for (const control of controls) control.disabled = true
    shell.setAttribute('aria-busy', 'true')
    let success = false
    try {
      const updated = await api('/api/pokedex', { method: 'POST', body: { settings: base } })
      if (!shell.isConnected) return
      indexState(updated)
      setNotice('Настройки сохранены.')
      drawSettings()
      drawThemes()
      drawCounts()
      drawList()
      if (profileId && document.querySelector('#modal')?.open) openProfile(profileId, focus)
      else if (focus) shell.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus()
      success = true
    } catch (error) {
      setNotice(error.message || 'Не удалось сохранить настройки.', true)
      drawSettings()
      if (profileId && document.querySelector('#modal')?.open) openProfile(profileId, focus, notice.textContent)
    } finally {
      shell.removeAttribute('aria-busy')
      for (const control of controls) if (control.isConnected) control.disabled = false
      saving = false
    }
    return success
  }

  function drawCounts() {
    const targetCount = state.targets.length
    const num = id => state.targets.filter(target => target.status === id).length
    const item = (count, name) => el('div', {}, el('strong', {}, nfmt.format(count)), el('span', {}, name))
    const obtained = num('collected')
    counts.replaceChildren(el('div', {class:'dex-completion'},
      el('span', {}, 'Прогресс покедекса'),
      el('strong', {}, nfmt.format(obtained), el('small', {}, ' / ' + nfmt.format(targetCount))),
      el('progress', {value:obtained, max:Math.max(targetCount,1), 'aria-label':'Собрано целей'})),
      el('div', {class:'dex-figures'}, item(state.species.length, 'видов в каталоге'),
        item(num('wanted'), 'в поиске'), item(num('unconfirmed') + num('catalog_unavailable'), 'без подтверждённой карты')))
  }

  function drawSettings() {
    const settings = state.settings
    const profiles = state.form_profiles
    const selected = profiles.find(profile => profile.form_mode === settings.form_mode
      && (profile.form_mode === 'species' || (
        profile.form_categories.length === settings.form_categories.length
        && profile.form_categories.every(category => settings.form_categories.includes(category)))))
    const choose = el('fieldset', { class: 'dex-categories dex-presets' }, el('legend', {}, 'Профиль коллекции'),
      ...profiles.map(profile => button(profileNames[profile.id], () => save(draft => {
        draft.form_mode = profile.form_mode
        draft.form_categories = [...profile.form_categories]
      }, `profile-${profile.id}`), {
        'data-focus': `profile-${profile.id}`, 'aria-pressed': String(profile.id === selected?.id),
      })),
      selected ? null : el('small', { class: 'muted' }, 'Свой набор форм'))
    const formChoices = el('fieldset', { class: 'dex-categories' }, el('legend', {}, 'Какие формы включать'),
      ...state.form_categories.map(id => check(categories[id] || id, settings.form_categories.includes(id), value =>
        save(draft => {
          draft.form_categories = value ? [...draft.form_categories, id] : draft.form_categories.filter(item => item !== id)
        }, `category-${id}`), { 'data-focus': `category-${id}` })))
    const order = el('select', { 'data-focus': 'order' },
      ...[['dex', 'По номеру National Dex'], ['family', 'По эволюционным линиям'], ['thematic', 'По тематическим группам']]
        .map(([value, name]) => el('option', { value }, name)))
    order.value = settings.display_order || 'dex'
    order.addEventListener('change', () => {
      page = 0
      save(draft => { draft.display_order = order.value }, 'order')
    })
    settingsPanel.replaceChildren(el('summary', {}, 'Правила коллекции'), el('div', { class: 'dex-rules' },
      choose, label('Порядок в покедексе', order),
      check('Только цели с подтверждёнными картами', settings.known_cards_only, value =>
        save(draft => { draft.known_cards_only = value }, 'known'), { 'data-focus': 'known' }),
      settings.form_mode === 'forms' ? formChoices : null))
  }

  function drawThemes() {
    const entries = el('div', { class: 'dex-themes' })
    const definitions = state.thematic_groups
    function themeEditor(group, isNew) {
      const name = el('input', { required: true, maxlength: 120, value: group.name })
      const numbers = el('input', { required: true, value: group.species_ids.join(', '), placeholder: '50, 51, 960, 961' })
      const error = el('span', { class: 'dex-error', role: 'alert' })
      const row = el('form', { class: 'dex-theme', onsubmit: async event => {
        event.preventDefault()
        if (!row.reportValidity() || saving) return
        const ids = [...new Set(numbers.value.trim().split(/[\s,]+/u).map(Number))]
        if (!name.value.trim() || !ids.length || ids.some(id => !Number.isInteger(id) || id < 1
            || !state.species.some(species => species.species_id === id))) {
          error.textContent = 'Укажи название и существующие номера Pokédex через запятую.'
          return
        }
        const data = { id: group.id, name: name.value.trim(), species_ids: ids }
        if (!await save(draft => {
          draft.thematic_groups = isNew
            ? [...draft.thematic_groups, data]
            : draft.thematic_groups.map(item => item.id === group.id ? data : item)
        })) error.textContent = notice.textContent
      } }, label('Название группы', name), label('Номера Pokédex', numbers),
      el('div', { class: 'dex-actions' },
        el('button', { type: 'submit' }, isNew ? 'Добавить группу' : 'Сохранить группу'),
        isNew ? null : button('Убрать группу', () => save(draft => {
          draft.thematic_groups = draft.thematic_groups.filter(item => item.id !== group.id)
        }), { 'aria-label': `Убрать группу ${group.name}` })),
      error)
      return row
    }
    for (const group of definitions) entries.append(themeEditor(group, false))
    entries.append(themeEditor({ id: 'theme-' + Date.now(), name: '', species_ids: [] }, true))
    themePanel.replaceChildren(el('summary', {}, 'Тематические группы'), entries)
  }

  function drawList() {
    const eligible = state.species.filter(species => speciesQuery(species, query) &&
      (!status || (activeTargets.get(species.species_id) || []).some(target => target.status === status)))
    const last = Math.max(0, Math.ceil(eligible.length / PAGE_SIZE) - 1)
    page = Math.min(page, last)
    const shown = eligible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    const cards = shown.map(species => {
      const targets = activeTargets.get(species.species_id) || []
      const representative = targets.find(target => target.preferred_print_id)
        || targets.find(target => target.collected) || targets.find(target => target.known_card)
      const owned = targets.filter(target => target.collected).length
      const visual = el('div', { class: 'dex-tile-art' }, imageOf(representative),
        el('span', { class: 'dex-number dex-no-art', 'aria-hidden': 'true' }, numberOf(species)))
      const marker = targets.length ? `${owned} из ${targets.length} в коллекции` : 'Цели выключены'
      return el('button', { type: 'button', class: 'dex-tile', onclick: () => openProfile(species.species_id) },
          visual, el('small', { class: 'dex-number' }, `№ ${numberOf(species)}`),
          el('strong', {}, species.name), el('small', {}, marker))
    })
    list.replaceChildren(...(cards.length ? cards : [el('p', { class: 'dex-empty' }, 'Виды не найдены. Проверь имя, номер или статус.')]))
    const turn = step => {
      page += step
      drawList()
      pageControls.querySelector('[data-page-counter]')?.focus()
    }
    pageControls.hidden = last === 0
    pageControls.replaceChildren(
      button('Назад', () => turn(-1), { disabled: page === 0 }),
      el('span', { 'data-page-counter': '', tabindex: -1 }, `${nfmt.format(page + 1)} из ${nfmt.format(last + 1)}`),
      button('Дальше', () => turn(1), { disabled: page === last }))
  }

  function targetControls(target) {
    const key = target.id
    const art = imageOf(target)
    const favorite = check('Добавить в избранное', target.favorite, value => save(draft => {
      const ids = new Set(draft.favorite_ids)
      if (value) ids.add(key)
      else ids.delete(key)
      draft.favorite_ids = [...ids]
    }, `favorite-${key}`), { 'data-focus': `favorite-${key}` })
    const prints = target.owned_prints || []
    const preferredFromCatalog = target.preferred_print_id
      && !prints.some(item => item.printing_id === target.preferred_print_id)
    const selected = el('select', {
      'data-focus': `print-${key}`, onchange: e => save(draft => {
        const value = e.target.value
        if (value) draft.preferred_prints[key] = value
        else delete draft.preferred_prints[key]
      }, `print-${key}`),
    }, el('option', { value: '' }, 'Выбрать автоматически'),
    preferredFromCatalog ? el('option', { value: target.preferred_print_id, selected: true }, 'Выбрана из каталога') : null,
    ...prints.map(item => el('option', {
      value: item.printing_id, selected: target.preferred_print_id === item.printing_id,
    }, printingName(item))))
    return el('div', { class: 'dex-target' },
      art ? el('div', { class: 'dex-target-art' }, art) : null,
      el('div', { class: 'dex-target-main' }, el('strong', {}, statusText[target.status] || ''),
        el('small', {}, `Варианты в каталоге · ${nfmt.format(target.card_count ?? target.card_ids.length)}`),
        target.known_card ? favorite : null,
        prints.length || preferredFromCatalog ? label('Карта для альбома', selected) : null,
        target.known_card ? button('Выбрать из каталога', () => choosePrinting(target), {
          'data-focus': `catalog-${key}`,
        }) : null))
  }

  function choosePrinting(target) {
    const results = el('div', { class: 'search-results', 'aria-live': 'polite' })
    const pagination = el('div', { class: 'dex-actions' })
    const input = el('input', { type: 'search', placeholder: 'Имя, номер или выпуск', 'aria-label': 'Поиск по выпускам цели' })
    const pageSize = 40
    let offset = 0
    let ticket = 0
    let timer
    function go(next) {
      offset = next
      update()
    }
    async function update() {
      const current = ++ticket
      results.textContent = 'Ищем карты…'
      pagination.replaceChildren()
      try {
        const path = '/api/pokedex/printings?' + new URLSearchParams({
          target: target.id, q: input.value.trim(), offset: String(offset),
        })
        const cards = await api(path)
        if (current !== ticket || !results.isConnected) return
        results.replaceChildren(...cards.map(card => button(printingName(card), () => save(draft => {
          draft.preferred_prints[target.id] = card.printing_id
        }, `catalog-${target.id}`), { class: 'result-button' })))
        if (!cards.length) results.textContent = 'Совпадений нет.'
        if (offset > 0) pagination.append(button('Предыдущие выпуски', () => go(offset - pageSize)))
        if (cards.length === pageSize) pagination.append(button('Следующие выпуски', () => go(offset + pageSize)))
      } catch (error) {
        if (current === ticket) results.textContent = error.message || 'Не удалось открыть выпуски.'
      }
    }
    input.addEventListener('input', () => {
      ++ticket
      clearTimeout(timer)
      offset = 0
      timer = setTimeout(update, 220)
    })
    showDialog('Карта для альбома', el('div', { class: 'search-box' },
      label('Поиск по выпускам цели', input), results, pagination,
      button('Назад к виду', () => openProfile(target.species_id, `catalog-${target.id}`))))
    input.focus()
    update()
  }

  function openProfile(id, focus, error) {
    const species = state.species.find(item => item.species_id === id)
    if (!species) return
    profileId = id
    const targets = activeTargets.get(id) || []
    const targetById = new Map(targets.map(target => [target.id, target]))
    const parent = state.species.find(item => item.species_id === species.parent)
    const children = state.species.filter(item => item.parent === id)
    const groups = state.thematic_groups.filter(group => group.species_ids.includes(id))
    const overrides = state.settings.form_overrides[String(id)] || {}
    const base = targetById.get(species.target_id)
    const forms = species.forms.map(form => {
      const override = overrides[form.id]
      const input = el('select', { 'data-focus': `form-${form.id}`, onchange: e => save(draft => {
        const values = (draft.form_overrides[String(id)] ||= {})
        if (e.target.value === 'auto') delete values[form.id]
        else values[form.id] = e.target.value === 'yes'
        if (!Object.keys(values).length) delete draft.form_overrides[String(id)]
      }, `form-${form.id}`) },
      el('option', { value: 'auto', selected: override === undefined }, 'По правилам коллекции'),
      el('option', { value: 'yes', selected: override === true }, 'Включить'),
      el('option', { value: 'no', selected: override === false }, 'Выключить'))
      const target = targetById.get(form.target_id)
      const evolutionRules = (species.evolutions || []).filter(edge => edge.form_id === form.id)
        .map(edge => {
          const ancestor = state.species.find(item => item.species_id === edge.parent)
          const ancestorForm = ancestor?.forms.find(item => item.id === edge.parent_form_id)
          return [ancestor?.name, ancestorForm?.category === 'base' ? null : ancestorForm?.name,
            edge.minimum_level ? `уровень ${edge.minimum_level}` : null, timeNames[edge.time_of_day]]
            .filter(Boolean).join(' · ')
        }).filter(Boolean)
      return el('li', { class: 'dex-form-item' },
        el('div', { class: 'dex-form-heading' },
          el('strong', {}, form.name), el('span', {}, categories[form.category] || form.category),
          el('span', {}, target ? 'Включена' : 'Вне раскладки')),
        evolutionRules.length ? el('small', {}, ...evolutionRules.map(rule => el('span', { class: 'dex-rule' }, rule))) : null,
        species.forms.length > 1 ? label(`Цель для формы ${form.name}`, input) : null,
        target ? targetControls(target) : el('small', {}, form.known_card
          ? `Подтверждённых вариантов · ${nfmt.format(form.card_count)}` : 'Карта формы не подтверждена'))
    })
    const evolution = parent || children.length ? el('p', {},
      parent ? `Из ${parent.name}` : '',
      parent && children.length ? ' · ' : '',
      children.length ? `Эволюции · ${children.map(item => item.name).join(', ')}` : '') : null
    const profile = el('section', { class: 'dex-profile', 'aria-label': 'Профиль вида' },
      error ? el('p', { role: 'alert', class: 'dex-error' }, error) : null,
      el('div', { class: 'dex-profile-meta' },
        el('strong', { class: 'dex-number' }, `№ ${numberOf(species)}`),
        el('span', {}, numberOfTargets(targets.length)),
        species.generation ? el('span', {}, `Поколение ${species.generation}`) : null,
        species.types?.length ? el('span', {}, species.types.map(type => typeNames[type] || type).join(' · ')) : null),
      check('Включать этот вид в покедекс', !(state.settings.excluded_species || []).includes(id), enabled =>
        save(draft => {
          const excluded = new Set(draft.excluded_species || [])
          if (enabled) excluded.delete(id)
          else excluded.add(id)
          draft.excluded_species = [...excluded]
        }, 'species-enabled'), { 'data-focus': 'species-enabled' }),
      evolution,
      groups.length ? el('p', {}, `Темы · ${groups.map(group => group.name).join(', ')}`) : null,
      base ? targetControls(base) : null,
      forms.length ? el('div', {}, el('h3', {}, 'Формы'), el('ul', { class: 'dex-form-list' }, ...forms)) : null)
    const dialog = showDialog(species.name, profile)
    if (focus) profile.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus()
    return dialog
  }

  try {
    indexState(await api('/api/pokedex'))
    if (!state.ready) {
      setNotice('Покедекс ещё не подготовлен. Открой настройки на компьютере и подготовь данные.')
      return
    }
    settingsPanel.hidden = themePanel.hidden = content.hidden = false
    setNotice(state.catalog_mapped ? '' : 'Каталог карт пока недоступен. Статусы форм появятся после подготовки данных.')
    drawSettings()
    drawThemes()
    drawCounts()
    drawList()
  } catch (error) {
    setNotice(error.message || 'Не удалось загрузить Pokédex.', true)
    notice.after(button('Повторить', () => renderPokedex(main)))
  }
}
