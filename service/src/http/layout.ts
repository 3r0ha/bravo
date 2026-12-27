import { dateLabel, localNow, weekdayShort } from '../domain/schedule.ts';

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** JSON для <script type="application/json">: «<» экранируем, чтобы строка не закрыла тег. */
export const jsonForScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

export const ASSET_VERSION = '7';

export function money(kop: number): string {
  return `${new Intl.NumberFormat('ru-RU').format(Math.round(kop / 100))} ₽`;
}

export const icon = (name: string, cls = '') =>
  `<svg class="i${cls ? ` ${cls}` : ''}" aria-hidden="true"><use href="/shared/icons.svg#${name}"></use></svg>`;

const WEEKDAY_FULL: Record<string, string> = {
  пн: 'понедельник', вт: 'вторник', ср: 'среда', чт: 'четверг', пт: 'пятница', сб: 'суббота', вс: 'воскресенье',
};

/** «понедельник, 21 декабря, 8:00» — в часовом поясе доставки. */
export function humanMoment(at: Date, timezone: string): string {
  const local = localNow(at, timezone);
  const h = Math.floor(local.minutes / 60);
  const m = String(local.minutes % 60).padStart(2, '0');
  return `${WEEKDAY_FULL[weekdayShort(local.date)]}, ${dateLabel(local.date)}, ${h}:${m}`;
}

export interface DemoInfo {
  /** Не null, если на стенде включён «режим показа» (другой день и час). */
  scenario: string | null;
}

export function page(input: {
  title: string;
  body: string;
  styles?: string[];
  scripts?: string[];
  bodyClass?: string;
  demo: DemoInfo | null;
  active?: 'shop' | 'manager';
  headerNav?: string;
  headerRight?: string;
}): string {
  const styles = ['/shared/bravo-tokens.css', '/shared/site.css', ...(input.styles ?? [])]
    .map((href) => `<link rel="stylesheet" href="${href}?v=${ASSET_VERSION}">`)
    .join('\n');
  const scripts = (input.scripts ?? []).map((src) => `<script src="${src}?v=${ASSET_VERSION}" defer></script>`).join('\n');

  const demo = input.demo;
  const demoBar = demo
    ? `<div class="demo-bar${demo.scenario ? ' demo-bar--scenario' : ''}" role="note">
  <div class="container demo-bar__inner">
    <div class="demo-bar__text">
      ${icon('play')}
      ${
        demo.scenario
          ? `<span><b>Режим показа:</b> <span class="long">представим, что </span>сейчас <b>${escapeHtml(demo.scenario)}</b></span>`
          : `<span><b>Демонстрация</b> — заказы тестовые, оплата не подключена</span>`
      }
    </div>
    <nav class="demo-bar__nav" aria-label="Разделы демонстрации">
      <a href="/shop"${input.active === 'shop' ? ' aria-current="page"' : ''}>${icon('store')}<span class="long">Сайт для покупателя</span><span class="short">Покупатель</span></a>
      <a href="/manager"${input.active === 'manager' ? ' aria-current="page"' : ''}>${icon('user')}<span class="long">Раздел менеджера</span><span class="short">Менеджер</span></a>
    </nav>
  </div>
</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#4F2A6D">
<title>${escapeHtml(input.title)} — БРАВО</title>
<link rel="icon" href="/shared/logo.svg" type="image/svg+xml">
<link rel="preload" href="/vendor/nunito-sans-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
${styles}
${scripts}
</head>
<body class="${input.bodyClass ?? ''}">
<a class="skip-link" href="#main">Перейти к содержимому</a>
${demoBar}
<header class="site-header">
  <div class="container site-header__inner">
    <a class="site-header__logo" href="${input.active === 'manager' ? '/manager' : '/shop'}" aria-label="БРАВО — на главную">
      <img src="/shared/logo.svg" alt="БРАВО" width="84" height="36">
      <span class="site-header__tagline">товары для праздника</span>
    </a>
    <div class="site-header__nav">${input.headerNav ?? ''}</div>
    <div class="site-header__right">${input.headerRight ?? ''}</div>
  </div>
</header>
<div id="main" tabindex="-1">
${input.body}
</div>
<footer class="site-footer">
  <div class="container site-footer__inner">
    <span>© БРАВО — воздушные шары и товары для праздника</span>
    <span>${demo ? 'Демонстрационная версия раздела «Доставка шаров»' : ''}</span>
  </div>
</footer>
</body>
</html>`;
}
