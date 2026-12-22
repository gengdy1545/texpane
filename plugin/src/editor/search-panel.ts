import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  selectMatches,
  setSearchQuery
} from '@codemirror/search';
import { runScopeHandlers, type EditorView, type Panel } from '@codemirror/view';

import type { zhCN } from './zh-CN.js';

export function createSearchPanel(view: EditorView, t: (key: keyof typeof zhCN) => string): Panel {
  const dom = document.createElement('div');
  dom.className = 'tex-find';
  const row = document.createElement('div');
  const replacements = document.createElement('div');
  replacements.hidden = true;
  dom.append(row, replacements);

  function field(name: string, label: string) {
    const input = document.createElement('input');
    input.name = name;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.oninput = commit;
    return input;
  }
  function button(label: string, text: string, action: () => void, icon = false) {
    const el = document.createElement('button');
    el.type = 'button';
    el.title = label;
    el.setAttribute('aria-label', label);
    el.textContent = text;
    if (icon) el.className = 'tex-icon';
    el.onclick = action;
    return el;
  }
  function option(label: string, text: string) {
    const el = button(label, text, () => {
      el.ariaPressed = String(el.ariaPressed !== 'true');
      commit();
      find.focus();
    });
    return el;
  }
  const find = field('search', t('Find'));
  find.setAttribute('main-field', 'true');
  const replace = field('replace', t('Replace with'));
  const expand = button(
    t('Toggle replace'),
    '›',
    () => {
      replacements.hidden = !replacements.hidden;
      expand.ariaExpanded = String(!replacements.hidden);
      (replacements.hidden ? find : replace).focus();
    },
    true
  );
  expand.ariaExpanded = 'false';
  const matchCase = option(t('Match case'), 'Aa');
  const word = option(t('Whole word'), 'ab');
  word.className = 'tex-word';
  const regex = option(t('Regular expression'), '.*');
  const group = document.createElement('div');
  group.className = 'tex-query';
  group.append(find, matchCase, word, regex);
  const actions = document.createElement('div');
  actions.className = 'tex-actions';
  const all = t('Select all');
  actions.append(
    button(t('Previous match'), '↑', () => findPrevious(view), true),
    button(t('Next match'), '↓', () => findNext(view), true),
    button(all, all, () => selectMatches(view)),
    button(t('Close search'), '×', () => closeSearchPanel(view), true)
  );
  row.append(expand, group, actions);
  const replaceLabel = t('Replace');
  const replaceAllLabel = t('Replace all');
  const replaceActions = document.createElement('div');
  replaceActions.className = 'tex-actions';
  replacements.append(replace, replaceActions);
  replaceActions.append(
    button(replaceLabel, replaceLabel, () => replaceNext(view)),
    button(replaceAllLabel, replaceAllLabel, () => replaceAll(view))
  );

  function commit() {
    const query = new SearchQuery({
      search: find.value,
      replace: replace.value,
      caseSensitive: matchCase.ariaPressed === 'true',
      wholeWord: word.ariaPressed === 'true',
      regexp: regex.ariaPressed === 'true'
    });
    if (!query.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(query) });
  }
  function sync() {
    const query = getSearchQuery(view.state);
    if (find.value !== query.search) find.value = query.search;
    if (replace.value !== query.replace) replace.value = query.replace;
    matchCase.ariaPressed = String(query.caseSensitive);
    word.ariaPressed = String(query.wholeWord);
    regex.ariaPressed = String(query.regexp);
    find.ariaInvalid = String(!!query.search && !query.valid);
    expand.hidden = view.state.readOnly;
    if (expand.hidden) {
      replacements.hidden = true;
      expand.ariaExpanded = 'false';
    }
  }
  dom.onkeydown = e => {
    if (e.isComposing) return;
    if (runScopeHandlers(view, e, 'search-panel')) e.preventDefault();
    else if (e.key === 'Enter' && (e.target === find || e.target === replace)) {
      e.preventDefault();
      if (e.target === replace) replaceNext(view);
      else (e.shiftKey ? findPrevious : findNext)(view);
    }
  };
  sync();
  return {
    dom,
    top: true,
    mount() {
      find.focus();
      find.select();
    },
    update(update) {
      if (
        update.startState.readOnly !== update.state.readOnly ||
        getSearchQuery(update.startState) !== getSearchQuery(update.state)
      )
        sync();
    }
  };
}
