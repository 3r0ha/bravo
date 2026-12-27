import type { Manager } from '../auth.ts';
import type { AppConfig } from '../config.ts';
import { escapeHtml, icon, page, type DemoInfo } from './layout.ts';

const MANAGER_STYLES = ['/vendor/toastr.min.css', '/manager/assets/manager.css'];
const MANAGER_SCRIPTS = ['/vendor/jquery.min.js', '/vendor/toastr.min.js', '/manager/assets/manager.js'];
const headerNav = `<span aria-current="page">${icon('clock')}Время доставки</span>`;

export function loginPage(input: { login?: string; error?: string; demo: DemoInfo | null }): string {
  const error = input.error
    ? `<div class="mgr-alert" role="alert">${icon('info', 'i--sm')}${escapeHtml(input.error)}</div>`
    : '';
  return page({
    title: 'Вход для менеджера',
    demo: input.demo,
    active: 'manager',
    styles: ['/manager/assets/manager.css'],
    headerNav,
    body: `
<main class="container mgr-login">
  <form class="card mgr-login__card" method="post" action="/manager/login" autocomplete="on">
    <div class="mgr-login__icon">${icon('user', 'i--lg')}</div>
    <h1 class="mgr-login__title">Раздел менеджера</h1>
    <p class="muted mgr-login__lead">Здесь отмечают, в какие часы курьер свободен, и смотрят заказы на доставку.</p>
    ${error}
    <label class="field">
      <span class="field__label">Логин</span>
      <input class="field__input" name="login" value="${escapeHtml(input.login ?? '')}" autocomplete="username" required autofocus>
    </label>
    <label class="field">
      <span class="field__label">Пароль</span>
      <input class="field__input" type="password" name="password" autocomplete="current-password" required>
    </label>
    <button type="submit" class="btn btn--lg btn--block">Войти</button>
  </form>
</main>`,
  });
}

export function managerPage(input: { manager: Manager; csrf: string; config: AppConfig; demo: DemoInfo | null }): string {
  const { rules, demoMode } = input.config;
  const pad = (n: number) => String(n).padStart(2, '0');
  const firstDefault = rules.defaultOpenHours[0] ?? rules.firstHour;
  const defaultLabel = `${pad(firstDefault)}:00–${pad(firstDefault + 1)}:00`;

  const user = `<div class="mgr-user">
    <span class="mgr-user__avatar" aria-hidden="true">${escapeHtml(input.manager.name.trim().charAt(0).toUpperCase() || 'М')}</span>
    <span class="mgr-user__name">${escapeHtml(input.manager.name)}</span>
    <form method="post" action="/manager/logout">
      <input type="hidden" name="csrf" value="${escapeHtml(input.csrf)}">
      <button type="submit" class="btn btn--ghost btn--sm" title="Выйти">${icon('logout')}<span class="mgr-user__logout">Выйти</span></button>
    </form>
  </div>`;

  const showcase = demoMode
    ? `<section class="card mgr-showcase" aria-labelledby="showcase-title">
        <h2 class="card__title" id="showcase-title">${icon('play')}Режим показа</h2>
        <p class="card__lead">Чтобы показать, как всё работает в разные дни, представьте, что сейчас другой день и час.
          Меняется только в демонстрации — и на сайте для покупателя, и здесь. Время стоит на месте, пока вы не выберете другое.</p>
        <div class="scenarios" id="scenarios" role="radiogroup" aria-label="Сценарий показа"></div>
        <details class="mgr-custom-time">
          <summary>Выбрать любой день и час</summary>
          <form class="mgr-custom-time__form" id="custom-time-form">
            <label class="field">
              <span class="field__label">Представим, что сейчас</span>
              <input class="field__input" type="datetime-local" id="custom-time-input" required>
            </label>
            <button type="submit" class="btn btn--secondary">Показать</button>
          </form>
        </details>
      </section>`
    : '';

  return page({
    title: 'Время доставки',
    demo: input.demo,
    active: 'manager',
    styles: MANAGER_STYLES,
    scripts: MANAGER_SCRIPTS,
    headerNav,
    headerRight: user,
    body: `
<main class="container mgr" id="mgr-app" data-csrf="${escapeHtml(input.csrf)}" data-demo="${demoMode ? '1' : '0'}" data-default-label="${defaultLabel}">
  <section class="mgr-top">
    <div class="mgr-top__text">
      <h1 class="mgr-top__title">Время доставки</h1>
      <p class="mgr-top__date">${icon('calendar', 'i--sm')}<span id="today-date">Загружаем…</span></p>
    </div>
    <div class="mgr-stats" id="stats" aria-live="polite"></div>
  </section>

  <div class="mgr-grid">
    <div class="mgr-col">
      <section class="card mgr-schedule" aria-labelledby="schedule-title">
        <div class="mgr-section-head">
          <div>
            <h2 class="card__title" id="schedule-title">${icon('calendar')}Расписание доставки</h2>
            <p class="card__lead">Выберите день и отметьте часы, когда курьер свободен. Можно заранее — хоть на месяцы вперёд.</p>
          </div>
          <label class="mgr-datepick">
            ${icon('calendar', 'i--sm')}<span>Другая дата</span>
            <input type="date" id="date-jump" aria-label="Перейти к дате">
          </label>
        </div>

        <div class="week">
          <button type="button" class="week__nav" data-week="-1" aria-label="Предыдущая неделя">${icon('arrow-left')}</button>
          <div class="week__days" id="week-days" role="tablist" aria-label="Дни"></div>
          <button type="button" class="week__nav" data-week="1" aria-label="Следующая неделя">${icon('arrow-right')}</button>
        </div>
        <p class="week__legend"><span class="week__legend-dot" aria-hidden="true"></span>— расписание дня изменено вручную. Без изменений: в будни ${defaultLabel}, в выходные доставки нет.</p>

        <div class="day-head">
          <div>
            <h3 class="day-head__title" id="day-title">Загружаем…</h3>
            <p class="day-head__sub" id="day-sub"></p>
          </div>
          <div class="day-head__actions">
            <button type="button" class="btn btn--secondary btn--sm" data-bulk="open">Открыть все часы</button>
            <button type="button" class="btn btn--ghost btn--sm" data-bulk="close">Закрыть весь день</button>
            <button type="button" class="btn btn--ghost btn--sm" data-reset title="Вернуть обычное расписание этого дня">${icon('rotate', 'i--sm')}Как обычно</button>
          </div>
        </div>
        <div id="day-note"></div>
        <div class="mgr-slots" id="day-slots" aria-live="polite"></div>

        <div class="mgr-capacity">
          <div class="mgr-capacity__text">
            <b>Курьер успевает за час</b>
            <span>Когда в часе наберётся столько заказов, покупатели перестанут видеть это время. Действует на все дни.</span>
          </div>
          <div class="mgr-capacity__control">
            <button type="button" class="mgr-capacity__btn" data-capacity="-1" aria-label="Меньше заказов в час">${icon('minus')}</button>
            <span class="mgr-capacity__value" id="capacity-value" aria-live="polite">—</span>
            <button type="button" class="mgr-capacity__btn" data-capacity="1" aria-label="Больше заказов в час">${icon('plus')}</button>
          </div>
        </div>
      </section>

      <section class="card mgr-orders" aria-labelledby="orders-title">
        <h2 class="card__title" id="orders-title">${icon('cart')}Заказы на доставку</h2>
        <p class="card__lead">Все предстоящие заказы по дням доставки. Новые заказы появляются здесь сами.</p>
        <div id="orders"></div>
      </section>
    </div>

    <aside class="mgr-col">
      <section class="card mgr-preview" aria-labelledby="preview-title">
        <h2 class="card__title" id="preview-title">${icon('store')}Что видят покупатели</h2>
        <p class="card__lead">Для быстрого выбора покупателю показаны сегодня, завтра и послезавтра, а любую другую дату он выбирает в календаре. Если день не настраивали — в будни ${defaultLabel}, в выходные доставки нет.</p>
        <div class="mgr-days" id="days"></div>
        ${demoMode ? `<a class="btn btn--outline btn--block" href="/shop" target="_blank" rel="noopener">${icon('store')}Открыть сайт для покупателя</a>` : ''}
      </section>
      ${showcase}
    </aside>
  </div>
</main>`,
  });
}
