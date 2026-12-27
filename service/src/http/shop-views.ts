import type { AppConfig } from '../config.ts';
import { dateLabel, weekdayShort } from '../domain/schedule.ts';
import type { CartView, OrderView, Product, Section } from '../shop-service.ts';
import { escapeHtml, icon, jsonForScript, money, page, type DemoInfo } from './layout.ts';

const SHOP_SCRIPTS = [
  '/vendor/jquery.min.js',
  '/vendor/jquery.maskedinput.js',
  '/vendor/toastr.min.js',
  '/vendor/jquery-ui.min.js',
  '/widget/bravo-slots.js',
  '/shop/static/shop.js',
  // Alpine — последним: он стартует сам, а shop.js к этому моменту уже зарегистрировал компонент.
  '/vendor/alpine.min.js',
];
const SHOP_STYLES = ['/vendor/toastr.min.css', '/widget/bravo-slots.css', '/shop/static/shop.css'];

/** 10 000 — рубли с пробелами, без знака */
const rubles = (kop: number) => new Intl.NumberFormat('ru-RU').format(Math.round(kop / 100));

const headerNav = `<span aria-current="page">${icon('balloon')}Надув шаров</span>`;

const cartButton = (cart: CartView) => `<a class="cart-btn" href="#summary" data-cart-btn aria-label="Ваш заказ">
  <span class="cart-btn__icon">${icon('cart')}<span class="cart-btn__count" data-cart-count data-count="${cart.count}">${cart.count || ''}</span></span>
  <span data-cart-total>${cart.count ? money(cart.totalKop) : 'Заказ'}</span>
</a>`;

const stepper = (current: 1 | 2 | 3, interactive: boolean) => {
  const items = [
    { n: 1, label: 'Наборы шаров' },
    { n: 2, label: 'Время и адрес' },
    { n: 3, label: 'Готово' },
  ];
  return `<ol class="stepper" aria-label="Шаги заказа">${items
    .map((it) => {
      if (interactive) {
        const cls = `{ 'is-current': step === ${it.n}, 'is-done': step > ${it.n} }`;
        const num = `<span class="stepper__num"><span x-show="step <= ${it.n}">${it.n}</span><span x-show="step > ${it.n}">${icon('check')}</span></span>`;
        return it.n === 1
          ? `<li><button type="button" class="stepper__item" x-bind:class="${cls}" x-on:click="goStep(1)" x-bind:aria-current="step === 1 ? 'step' : null">${num}<span class="stepper__label">${it.label}</span></button></li>`
          : `<li class="stepper__item" x-bind:class="${cls}" x-bind:aria-current="step === ${it.n} ? 'step' : null">${num}<span class="stepper__label">${it.label}</span></li>`;
      }
      const state = it.n < current ? 'is-done' : it.n === current ? 'is-current' : '';
      const num = it.n < current || it.n === 3 ? icon('check') : String(it.n);
      return `<li class="stepper__item ${state}"${it.n === current ? ' aria-current="step"' : ''}><span class="stepper__num">${num}</span><span class="stepper__label">${it.label}</span></li>`;
    })
    .join('')}</ol>`;
};

export function shopPage(input: {
  sections: Section[];
  products: Product[];
  cart: CartView;
  config: AppConfig;
  demo: DemoInfo | null;
}): string {
  const { config } = input;
  const data = {
    sections: input.sections,
    products: input.products,
    cart: input.cart,
    freeDeliveryFromKop: config.freeDeliveryFromKop,
    deliveryPriceKop: config.deliveryPriceKop,
    phone: config.shopPhone,
  };

  const body = `
<main class="shop" x-data="inflateShop" x-cloak>
  <section class="shop-hero" x-show="step === 1">
    <div class="container shop-hero__inner">
      <nav class="breadcrumbs" aria-label="Вы здесь"><a href="/shop">Главная</a><span aria-hidden="true">/</span><span>Надув шаров</span></nav>
      <h1 class="shop-hero__title">Шары с гелием с доставкой</h1>
      <p class="shop-hero__lead">Выберите готовые наборы — надуем гелием и привезём по Екатеринбургу в удобный час.</p>
      <ul class="facts">
        <li class="facts__item facts__item--accent">${icon('clock')}<span>Ближайшая доставка: <b x-text="nearestText">загружаем…</b></span></li>
        <li class="facts__item">${icon('balloon')}<span>Уже надутые — гелий входит в цену</span></li>
        <li class="facts__item">${icon('truck')}<span>Доставка ${money(config.deliveryPriceKop)}, от ${money(config.freeDeliveryFromKop)} — бесплатно</span></li>
      </ul>
    </div>
  </section>

  <div class="container">
    <div class="shop__steps">${stepper(1, true)}</div>

    <div class="shop__layout">
      <div class="shop__main">

        <!-- Шаг 1. Выбор наборов -->
        <section x-show="step === 1" x-transition.opacity.duration.200ms aria-labelledby="step1-title">
          <h2 class="visually-hidden" id="step1-title">Выберите наборы шаров</h2>
          <div class="toolbar">
            <div class="tabs" role="tablist" aria-label="Повод">
              <button type="button" role="tab" class="tabs__item" x-bind:class="{ 'is-active': section === 'all' }"
                      x-bind:aria-selected="section === 'all'" x-on:click="section = 'all'">
                Все <span class="tabs__count" x-text="products.length"></span>
              </button>
              <template x-for="s in sections" :key="s.slug">
                <button type="button" role="tab" class="tabs__item" x-bind:class="{ 'is-active': section === s.slug }"
                        x-bind:aria-selected="section === s.slug" x-on:click="section = s.slug">
                  <span x-text="s.name"></span> <span class="tabs__count" x-text="countIn(s.slug)"></span>
                </button>
              </template>
            </div>
            <label class="sort">
              <span class="visually-hidden">Сортировка</span>
              <select x-model="sort" class="sort__select">
                <option value="popular">Сначала популярные</option>
                <option value="cheap">Сначала дешевле</option>
                <option value="expensive">Сначала дороже</option>
              </select>
            </label>
          </div>

          <ul class="grid">
            <template x-for="p in visibleProducts()" :key="p.id">
              <li class="pcard" x-bind:class="{ 'is-selected': qtyOf(p.id) > 0 }">
                <div class="pcard__media">
                  <img x-bind:src="p.imageUrl" x-bind:alt="'Набор шаров «' + p.title + '»'" loading="lazy" width="320" height="320">
                  <span class="pcard__badge" x-show="p.pieces" x-text="balloonsText(p)"></span>
                  <span class="pcard__incart" x-show="qtyOf(p.id) > 0">${icon('check', 'i--sm')}<span x-text="'В заказе: ' + qtyOf(p.id)"></span></span>
                </div>
                <div class="pcard__body">
                  <h3 class="pcard__title" x-text="'«' + p.title + '»'"></h3>
                  <div class="pcard__meta" x-text="'Размер шаров ' + p.size"></div>
                  <div class="pcard__foot">
                    <span class="pcard__price" x-text="money(p.priceKop)"></span>
                    <button type="button" class="btn btn--sm pcard__add" x-show="qtyOf(p.id) === 0" x-on:click="inc(p)">
                      ${icon('plus')}В заказ
                    </button>
                    <div class="qty" x-show="qtyOf(p.id) > 0">
                      <button type="button" class="qty__btn" x-on:click="dec(p)" x-bind:aria-label="'Убрать один набор «' + p.title + '»'">${icon('minus')}</button>
                      <span class="qty__value" x-text="qtyOf(p.id)" aria-live="polite"></span>
                      <button type="button" class="qty__btn" x-on:click="inc(p)" x-bind:aria-label="'Добавить ещё один набор «' + p.title + '»'">${icon('plus')}</button>
                    </div>
                  </div>
                </div>
              </li>
            </template>
          </ul>
        </section>

        <!-- Шаг 2. Время, адрес, получатель -->
        <form id="checkout-form" class="checkout" x-show="step === 2" x-transition.opacity.duration.200ms
              x-on:submit.prevent="submit()" novalidate aria-labelledby="step2-title">
          <h2 class="visually-hidden" id="step2-title">Время и адрес доставки</h2>
          <button type="button" class="link-btn checkout__back" x-on:click="goStep(1)">${icon('arrow-left')}Вернуться к выбору наборов</button>

          <section class="card checkout__block" id="when">
            <h3 class="card__title">${icon('calendar')}Когда доставить</h3>
            <p class="card__lead">Выберите день и удобный час — курьер приедет в этот интервал. В субботу и воскресенье обычно не доставляем.</p>
            <div id="delivery-slots" x-ignore></div>
            <p class="field__error checkout__slot-error" x-show="errors.slot" role="alert">${icon('info', 'i--sm')}<span x-text="errors.slot"></span></p>
          </section>

          <section class="card checkout__block">
            <h3 class="card__title">${icon('pin')}Куда доставить</h3>
            <p class="card__lead">Привезём по Екатеринбургу транспортом БРАВО.</p>
            <div class="form-grid form-grid--address">
              <label class="field form-grid__wide">
                <span class="field__label">Улица и дом</span>
                <input class="field__input" name="address" x-model="form.address" autocomplete="street-address"
                       placeholder="Например: Базовый переулок, 52" x-on:blur="validate('address')"
                       x-bind:class="{ 'is-error': errors.address }" x-bind:aria-invalid="!!errors.address">
                <span class="field__error" x-show="errors.address" x-text="errors.address"></span>
              </label>
              <label class="field">
                <span class="field__label">Квартира или офис <span class="opt">— если есть</span></span>
                <input class="field__input" name="flat" x-model="form.flat" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">Подъезд <span class="opt">— если есть</span></span>
                <input class="field__input" name="entrance" x-model="form.entrance" inputmode="numeric">
              </label>
            </div>
          </section>

          <section class="card checkout__block">
            <h3 class="card__title">${icon('user')}Кто получит заказ</h3>
            <p class="card__lead">Позвоним по этому номеру, чтобы подтвердить заказ.</p>
            <div class="form-grid">
              <label class="field">
                <span class="field__label">Имя</span>
                <input class="field__input" name="firstName" x-model="form.firstName" autocomplete="given-name"
                       x-on:blur="validate('firstName')" x-bind:class="{ 'is-error': errors.firstName }" x-bind:aria-invalid="!!errors.firstName">
                <span class="field__error" x-show="errors.firstName" x-text="errors.firstName"></span>
              </label>
              <label class="field">
                <span class="field__label">Фамилия</span>
                <input class="field__input" name="lastName" x-model="form.lastName" autocomplete="family-name"
                       x-on:blur="validate('lastName')" x-bind:class="{ 'is-error': errors.lastName }" x-bind:aria-invalid="!!errors.lastName">
                <span class="field__error" x-show="errors.lastName" x-text="errors.lastName"></span>
              </label>
              <label class="field">
                <span class="field__label">Телефон</span>
                <input class="field__input" name="phone" x-ref="phone" type="tel" autocomplete="tel" placeholder="+7 (___) ___-__-__"
                       x-on:blur="validate('phone')" x-bind:class="{ 'is-error': errors.phone }" x-bind:aria-invalid="!!errors.phone">
                <span class="field__error" x-show="errors.phone" x-text="errors.phone"></span>
              </label>
              <label class="field">
                <span class="field__label">Email <span class="opt">— необязательно, пришлём чек</span></span>
                <input class="field__input" name="email" type="email" x-model="form.email" autocomplete="email"
                       x-on:blur="validate('email')" x-bind:class="{ 'is-error': errors.email }" x-bind:aria-invalid="!!errors.email">
                <span class="field__error" x-show="errors.email" x-text="errors.email"></span>
              </label>
            </div>
            <button type="button" class="link-btn checkout__comment-toggle" x-show="!showComment" x-on:click="showComment = true; $nextTick(() => $refs.comment.focus())">
              ${icon('message')}Добавить пожелание для курьера
            </button>
            <label class="field checkout__comment" x-show="showComment">
              <span class="field__label">Пожелание для курьера <span class="opt">— необязательно</span></span>
              <textarea class="field__input field__textarea" name="comment" x-ref="comment" x-model="form.comment" rows="3"
                        placeholder="Например: позвонить за 15 минут, домофон не работает"></textarea>
            </label>
          </section>

          <div class="checkout__submit">
            <p class="checkout__terms">Стоимость сборки заказа учтена в итоговой сумме.${config.demoMode ? ' В демонстрации оплата не подключена — заказ сразу увидит менеджер.' : ''}</p>
            <button type="submit" class="v23-inflate-cart__button button" x-bind:disabled="submitting">
              <span x-text="submitting ? 'Оформляем…' : 'Оформить заказ'"></span>
            </button>
          </div>
        </form>
      </div>

      <!-- Корзина — разметка и классы как в конструкторе надува на brav-o.ru (v24-basket-block / v23-inflate-cart) -->
      <aside class="shop__side v24-basket-layout__side" id="summary" aria-label="Ваш заказ">

        <!-- Шаг 1: корзина с изменением количества -->
        <div class="v24-basket-block" x-show="step === 1 && cart.count > 0">
          <div class="v23-inflate-cart">
            <div class="v23-inflate-cart__heading">
              <div class="v23-inflate-cart__title">Ваш заказ</div>
            </div>
            <div class="v23-inflate-cart__items">
              <template x-for="line in cart.items" :key="line.productId">
                <div class="v23-inflate-cart__row">
                  <div class="v23-inflate-cart__product">
                    <img x-bind:src="line.imageUrl" x-bind:alt="line.name" height="64" width="64" loading="lazy" class="v23-inflate-cart__image">
                    <div x-text="line.name" class="v23-inflate-cart__name"></div>
                  </div>
                  <div class="v23-inflate-cart__sum">
                    <div><span x-text="rub(line.priceKop)"></span> ₽</div>
                    <div>&times;</div>
                    <div x-text="qtyOf(line.productId)"></div>
                    <div class="v23-inflate-cart__sum-buttons">
                      <button x-on:click="incLine(line)" type="button" class="v23-inflate-cart__sum-button v23-inflate-cart__sum-button--inc" x-bind:aria-label="'Добавить: ' + line.name">+</button>
                      <button x-on:click="decLine(line)" type="button" class="v23-inflate-cart__sum-button v23-inflate-cart__sum-button--dec" x-bind:aria-label="'Убрать один: ' + line.name">-</button>
                    </div>
                  </div>
                  <button x-on:click="removeLine(line)" type="button" class="v23-inflate-cart__remove" x-bind:aria-label="'Удалить из заказа: ' + line.name"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M9.33 3.5v-.47c0-.65 0-.98-.12-1.23a1.17 1.17 0 0 0-.51-.51c-.25-.13-.58-.13-1.23-.13h-.94c-.65 0-.98 0-1.23.13-.22.11-.4.29-.51.51-.13.25-.13.58-.13 1.23v.47m1.17 3.21v2.92m2.33-2.92v2.92M1.75 3.5h10.5m-1.17 0v6.53c0 .98 0 1.47-.19 1.85-.17.33-.43.6-.76.76-.38.19-.87.19-1.85.19H5.72c-.98 0-1.47 0-1.85-.19a1.75 1.75 0 0 1-.76-.76c-.19-.38-.19-.87-.19-1.85V3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
                </div>
              </template>
              <template x-for="a in cart.accessories" :key="a.code">
                <div class="v23-inflate-cart__row">
                  <div class="v23-inflate-cart__product">
                    <img x-bind:src="a.imageUrl" x-bind:alt="a.name" height="64" width="64" loading="lazy" class="v23-inflate-cart__image">
                    <div x-text="a.name" class="v23-inflate-cart__name"></div>
                  </div>
                  <div class="v23-inflate-cart__sum">
                    <div><span x-text="rub(a.priceKop)"></span> ₽</div>
                    <div>&times;</div>
                    <div x-text="a.qty"></div>
                  </div>
                </div>
              </template>
            </div>
            <div class="v23-inflate-cart__row v26-inflate-assembly">
              <div>Сборка заказа</div>
              <div class="v23-inflate-cart__sum" x-text="assemblyText()"></div>
            </div>
            <div class="v23-inflate-cart__row v23-inflate-cart__row--lg">
              <div class="v23-inflate-cart__name">Итого:</div>
              <div class="v23-inflate-cart__sum"><span x-text="formatNum(cart.totalKop)"></span> ₽</div>
            </div>
            <button x-on:click="goCheckout()" type="button" class="v23-inflate-cart__button button">Оформить заказ</button>
          </div>
        </div>

        <div class="v24-basket-block" x-show="step === 1">
          <div class="v23-inflate-note">
            <div class="v23-inflate-note__image"><svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="M20 36.67c9.2 0 16.67-7.47 16.67-16.67S29.2 3.33 20 3.33 3.33 10.8 3.33 20 10.8 36.67 20 36.67Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 26.67V20m0-6.67h.02" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
            <div class="v23-inflate-note__text">
              <div class="v23-inflate-note__title">Примечание</div>
              <div class="v23-inflate-note__brief">
                Цена указана с учётом стоимости шаров, гелия, ленты и наполнения шаров гелием.<br>
                При заказе &lt; ${rubles(config.freeDeliveryFromKop)} руб. стоимость сборки заказа составит ${rubles(config.deliveryPriceKop)} руб.<br>
                При заказе &gt; ${rubles(config.freeDeliveryFromKop)} руб. сборка заказа БЕСПЛАТНО.<br>
                После поступления оплаты возврат товара и услуги невозможен.
              </div>
            </div>
          </div>
        </div>

        <!-- Шаг 2: итог заказа с кнопкой «Изменить» -->
        <div class="v24-basket-block" x-show="step === 2">
          <div class="v23-inflate-cart">
            <div class="v23-inflate-cart__heading">
              <div class="v23-inflate-cart__title">Ваш заказ</div>
              <button x-on:click="goStep(1)" type="button" class="v23-inflate-cart__back">Изменить</button>
            </div>
            <div class="v23-inflate-cart__items">
              <template x-for="line in cart.items" :key="line.productId">
                <div class="v23-inflate-cart__row">
                  <div class="v23-inflate-cart__product">
                    <img x-bind:src="line.imageUrl" x-bind:alt="line.name" height="64" width="64" loading="lazy" class="v23-inflate-cart__image">
                    <div x-text="line.name" class="v23-inflate-cart__name"></div>
                  </div>
                  <div class="v23-inflate-cart__sum"><span x-text="line.qty"></span> &times; <span x-text="rub(line.priceKop)"></span> ₽</div>
                </div>
              </template>
              <template x-for="a in cart.accessories" :key="a.code">
                <div class="v23-inflate-cart__row">
                  <div class="v23-inflate-cart__product">
                    <img x-bind:src="a.imageUrl" x-bind:alt="a.name" height="64" width="64" loading="lazy" class="v23-inflate-cart__image">
                    <div x-text="a.name" class="v23-inflate-cart__name"></div>
                  </div>
                  <div class="v23-inflate-cart__sum"><span x-text="a.qty"></span> &times; <span x-text="rub(a.priceKop)"></span> ₽</div>
                </div>
              </template>
            </div>
            <div class="v23-inflate-cart__row v26-inflate-assembly">
              <div>Сборка заказа</div>
              <div class="v23-inflate-cart__sum" x-text="assemblyText()"></div>
            </div>
            <div class="v23-inflate-cart__row v23-inflate-cart__row--lg">
              <div class="v23-inflate-cart__name">Итого:</div>
              <div class="v23-inflate-cart__sum"><span x-text="formatNum(cart.totalKop)"></span> ₽</div>
            </div>
          </div>
        </div>
      </aside>
    </div>
  </div>

  <!-- Нижняя панель на телефоне -->
  <div class="mbar" x-show="cart.count > 0" x-transition.opacity>
    <div class="mbar__info">
      <span x-text="setsText(cart.count)"></span>
      <b x-text="money(cart.totalKop)"></b>
    </div>
    <button type="button" class="btn" x-show="step === 1" x-on:click="goCheckout()">Далее${icon('arrow-right')}</button>
    <button type="submit" form="checkout-form" class="btn btn--accent" x-show="step === 2" x-bind:disabled="submitting">Оформить</button>
  </div>
</main>
<script type="application/json" id="shop-data">${jsonForScript(data)}</script>`;

  return page({
    title: 'Шары с гелием с доставкой',
    body,
    styles: SHOP_STYLES,
    scripts: SHOP_SCRIPTS,
    bodyClass: 'is-shop',
    demo: input.demo,
    active: 'shop',
    headerNav,
    headerRight: cartButton(input.cart),
  });
}

/** Набор шаров "Ура, девочка" 7 в 1 → Набор «Ура, девочка» · 7 шаров */
const prettyName = (name: string) => {
  const m = /"(.+)"\s*(\d+)?/.exec(name);
  if (!m) return name.trim();
  const n = Number(m[2]);
  const balloons = n ? ` · ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'шар' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'шара' : 'шаров'}` : '';
  return `Набор «${m[1]}»${balloons}`;
};

const WEEKDAY_FULL: Record<string, string> = {
  пн: 'понедельник', вт: 'вторник', ср: 'среда', чт: 'четверг', пт: 'пятница', сб: 'суббота', вс: 'воскресенье',
};

export function orderPage(input: { order: OrderView; config: AppConfig; demo: DemoInfo | null }): string {
  const { order, config } = input;
  const weekday = WEEKDAY_FULL[weekdayShort(order.deliveryDate)] ?? '';
  const sets = order.items.filter((i) => i.kind === 'set');
  const accessoriesSum = order.items
    .filter((i) => i.kind === 'accessory')
    .reduce((s, i) => s + i.priceKop * i.qty, 0);
  const [from, to] = order.deliveryLabel.split('–');

  const lines = sets
    .map(
      (i) => `<tr>
        <td>${escapeHtml(prettyName(i.name))}</td>
        <td class="num">${i.qty} шт.</td>
        <td class="num">${money(i.priceKop * i.qty)}</td>
      </tr>`,
    )
    .join('');

  const body = `
<main class="container order-done">
  <div class="shop__steps">${stepper(3, false)}</div>
  <div class="order-done__grid">
    <section class="card order-done__main">
      <div class="order-done__head">
        <div class="order-done__badge">${icon('check', 'i--lg')}</div>
        <div>
          <h1 class="order-done__title">Спасибо! Заказ №&nbsp;${order.id} принят</h1>
          <p class="muted">Менеджер позвонит по номеру ${escapeHtml(order.phone)}, чтобы подтвердить заказ.</p>
        </div>
      </div>

      <div class="order-done__when">
        ${icon('calendar', 'i--lg')}
        <div>
          <span class="order-done__when-label">Привезём</span>
          <b>${escapeHtml(weekday)}, ${escapeHtml(dateLabel(order.deliveryDate))}${order.deliveryDate.slice(0, 4) !== order.createdAt.slice(0, 4) ? ` ${order.deliveryDate.slice(0, 4)}` : ''}, с ${escapeHtml(from ?? '')} до ${escapeHtml(to ?? '')}</b>
        </div>
      </div>

      <dl class="order-done__info">
        <div><dt>${icon('pin', 'i--sm')}Адрес</dt><dd>${escapeHtml(order.address)}</dd></div>
        <div><dt>${icon('user', 'i--sm')}Получатель</dt><dd>${escapeHtml(order.customerName)}, ${escapeHtml(order.phone)}</dd></div>
        ${order.comment ? `<div><dt>${icon('message', 'i--sm')}Пожелание</dt><dd>${escapeHtml(order.comment)}</dd></div>` : ''}
      </dl>

      <table class="table order-done__table">
        <tbody>${lines}
          <tr class="is-accessory"><td>Грузики и пакеты для перевозки</td><td></td><td class="num">${money(accessoriesSum)}</td></tr>
          <tr class="is-accessory"><td>Сборка и доставка</td><td></td><td class="num">${order.deliveryPriceKop ? money(order.deliveryPriceKop) : 'бесплатно'}</td></tr>
        </tbody>
        <tfoot><tr><td>Итого</td><td></td><td class="num">${money(order.totalKop)}</td></tr></tfoot>
      </table>
    </section>

    <aside class="card order-done__next">
      <h2 class="card__title">Что дальше</h2>
      <ol class="timeline">
        <li class="is-done"><b>Заказ принят</b><span>Он уже у менеджера</span></li>
        <li><b>Подтверждение</b><span>Менеджер позвонит и всё уточнит</span></li>
        <li><b>Надуваем шары</b><span>Прямо перед выездом, чтобы дольше держались</span></li>
        <li><b>Доставка</b><span>Курьер приедет с ${escapeHtml(from ?? '')} до ${escapeHtml(to ?? '')}</span></li>
      </ol>
      ${
        config.demoMode
          ? `<div class="order-done__demo">
        <p><b>Для демонстрации:</b> откройте раздел менеджера — заказ уже там, а выбранное время занято.</p>
        <a class="btn btn--block" href="/manager">${icon('user')}Открыть раздел менеджера</a>
        <a class="btn btn--outline btn--block" href="/shop">Оформить ещё один заказ</a>
      </div>`
          : `<a class="btn btn--outline btn--block" href="/shop">Вернуться в магазин</a>`
      }
    </aside>
  </div>
</main>`;
  return page({
    title: `Заказ № ${order.id}`,
    body,
    styles: ['/shop/static/shop.css'],
    demo: input.demo,
    active: 'shop',
    headerNav,
  });
}
