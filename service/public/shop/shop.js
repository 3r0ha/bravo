/*
 * Витрина «Надув шаров» (демо). Как на brav-o.ru: Alpine.js 3 для конструктора,
 * jQuery для плагинов (маска телефона, уведомления toastr, выбор времени доставки).
 */
(function () {
  'use strict';

  var moneyFmt = new Intl.NumberFormat('ru-RU');
  function money(kop) {
    return moneyFmt.format(Math.round((kop || 0) / 100)) + ' ₽';
  }
  function plural(n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }
  var WEEKDAY_ACC = { 'пн': 'в понедельник', 'вт': 'во вторник', 'ср': 'в среду', 'чт': 'в четверг', 'пт': 'в пятницу', 'сб': 'в субботу', 'вс': 'в воскресенье' };
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function api(method, url, body) {
    return fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data };
      });
    });
  }

  function isMobile() { return window.matchMedia('(max-width: 767px)').matches; }

  if (window.toastr) {
    toastr.options = { positionClass: isMobile() ? 'toast-bottom-center' : 'toast-bottom-right', timeOut: 3000, newestOnTop: true, preventDuplicates: true };
  }

  document.addEventListener('alpine:init', function () {
    var initial = JSON.parse(document.getElementById('shop-data').textContent);

    window.Alpine.data('inflateShop', function () {
      return {
        step: 1,
        section: 'all',
        sort: 'popular',
        sections: initial.sections,
        products: initial.products,
        cart: initial.cart,
        qty: {},
        pending: {},
        slot: null,
        slotsMounted: false,
        nearestText: 'загружаем…',
        submitting: false,
        showComment: false,
        form: { lastName: '', firstName: '', email: '', address: '', flat: '', entrance: '', comment: '' },
        errors: {},

        init: function () {
          var self = this;
          this.syncQtyFromCart();
          if (window.jQuery && jQuery.fn.mask) {
            jQuery(this.$refs.phone).mask('+7 (999) 999-99-99', { autoclear: false });
          }
          this.$watch('cart', function (cart) { self.updateHeaderCart(cart); });
          this.loadNearest();

          // «Назад» в браузере со второго шага возвращает к выбору наборов
          window.addEventListener('popstate', function (e) {
            var step = (e.state && e.state.step) || 1;
            if (step === 2 && self.cart.count === 0) step = 1;
            self.step = step;
            if (step === 2) self.mountSlots();
          });
          if (location.hash === '#oformlenie' && this.cart.count > 0) {
            history.replaceState({ step: 2 }, '', '#oformlenie');
            this.step = 2;
            this.$nextTick(function () { self.mountSlots(); });
          } else {
            history.replaceState({ step: 1 }, '', location.pathname);
          }
        },

        money: money,

        // Как в корзине на brav-o.ru: «1609 ₽ × 2», «Итого: 2 213 ₽», «Сборка заказа: 500 ₽»
        rub: function (kop) { return String(Math.round((kop || 0) / 100)); },
        formatNum: function (kop) { return moneyFmt.format(Math.round((kop || 0) / 100)); },
        assemblyText: function () {
          return this.cart.deliveryPriceKop ? moneyFmt.format(Math.round(this.cart.deliveryPriceKop / 100)) + ' ₽' : 'Бесплатно';
        },

        // ---------- каталог ----------

        countIn: function (slug) {
          return this.products.filter(function (p) { return p.section === slug; }).length;
        },

        visibleProducts: function () {
          var section = this.section;
          var list = section === 'all' ? this.products.slice() : this.products.filter(function (p) { return p.section === section; });
          if (this.sort === 'cheap') list.sort(function (a, b) { return a.priceKop - b.priceKop; });
          if (this.sort === 'expensive') list.sort(function (a, b) { return b.priceKop - a.priceKop; });
          return list;
        },

        balloonsText: function (p) {
          var n = parseInt(p.pieces, 10);
          return n ? n + ' ' + plural(n, 'шар', 'шара', 'шаров') : '';
        },

        setsText: function (n) {
          return n + ' ' + plural(n, 'набор', 'набора', 'наборов');
        },

        loadNearest: function () {
          var self = this;
          api('GET', '/api/v1/slots').then(function (res) {
            var days = (res.data && res.data.days) || [];
            for (var i = 0; i < days.length; i++) {
              var d = days[i];
              if (d.slots.length) {
                var when = i === 0 ? 'сегодня' : i === 1 ? 'завтра' : WEEKDAY_ACC[d.weekday] + ', ' + d.dateLabel;
                self.nearestText = when + ' с ' + d.slots[0].label.replace('–', ' до ');
                return;
              }
            }
            self.nearestText = 'уточним по телефону';
          }).catch(function () { self.nearestText = 'уточним по телефону'; });
        },

        // ---------- корзина ----------

        syncQtyFromCart: function () {
          var qty = {};
          this.cart.items.forEach(function (line) { qty[line.productId] = line.qty; });
          this.qty = qty;
        },

        qtyOf: function (id) { return this.qty[id] || 0; },
        inc: function (p) { this.setQty(p.id, this.qtyOf(p.id) + 1); },
        dec: function (p) { this.setQty(p.id, this.qtyOf(p.id) - 1); },
        removeLine: function (line) { this.setQty(line.productId, 0); },
        incLine: function (line) { this.setQty(line.productId, this.qtyOf(line.productId) + 1); },
        decLine: function (line) { this.setQty(line.productId, this.qtyOf(line.productId) - 1); },

        /** Счётчик меняется сразу, запрос уходит через 250 мс с последним значением. */
        setQty: function (productId, value) {
          var self = this;
          var n = Math.max(0, Math.min(99, parseInt(value, 10) || 0));
          var before = this.qtyOf(productId);
          this.qty[productId] = n;
          if (n > before) this.bumpCart();
          clearTimeout(this.pending[productId]);
          this.pending[productId] = setTimeout(function () {
            api('PUT', '/shop/api/cart/items/' + productId, { qty: n }).then(function (res) {
              if (!res.ok) {
                toastr.error(res.data.message || 'Не получилось изменить заказ — попробуйте ещё раз');
                self.qty[productId] = before;
                return;
              }
              self.cart = res.data;
              if (self.step === 2 && self.cart.count === 0) self.goStep(1);
            }).catch(function () {
              self.qty[productId] = before;
              toastr.error('Нет связи с сервером — проверьте интернет');
            });
          }, 250);
        },

        updateHeaderCart: function (cart) {
          jQuery('[data-cart-count]').attr('data-count', cart.count).text(cart.count || '');
          jQuery('[data-cart-total]').text(cart.count ? money(cart.totalKop) : 'Заказ');
        },

        bumpCart: function () {
          var btn = document.querySelector('[data-cart-btn]');
          if (!btn) return;
          btn.classList.remove('is-bump');
          void btn.offsetWidth;
          btn.classList.add('is-bump');
        },

        // ---------- шаги ----------

        goStep: function (n) {
          if (n === this.step) return;
          if (n === 1) {
            this.step = 1;
            history.pushState({ step: 1 }, '', location.pathname);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        },

        goCheckout: function () {
          if (this.cart.count === 0) {
            toastr.info('Выберите хотя бы один набор — нажмите «В заказ» на карточке');
            return;
          }
          this.step = 2;
          history.pushState({ step: 2 }, '', '#oformlenie');
          this.mountSlots();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        },

        mountSlots: function () {
          var self = this;
          if (this.slotsMounted) {
            jQuery('#delivery-slots').bravoSlots('refresh');
            return;
          }
          this.slotsMounted = true;
          jQuery('#delivery-slots').bravoSlots({
            apiBase: '',
            phone: initial.phone,
            onChange: function (slot) {
              self.slot = slot;
              if (slot) delete self.errors.slot;
            }
          });
        },

        // ---------- проверка формы ----------

        rules: {
          address: function (v) { return v.trim().length >= 5 ? '' : 'Укажите улицу и номер дома'; },
          firstName: function (v) { return v.trim().length >= 2 ? '' : 'Укажите имя получателя'; },
          lastName: function (v) { return v.trim().length >= 2 ? '' : 'Укажите фамилию получателя'; },
          phone: function (v) { return v.replace(/\D/g, '').length === 11 ? '' : 'Введите номер полностью: +7 и 10 цифр'; },
          email: function (v) { return !v.trim() || EMAIL_RE.test(v.trim()) ? '' : 'Проверьте email — похоже, в нём опечатка'; }
        },

        value: function (field) {
          return field === 'phone' ? (this.$refs.phone.value || '') : (this.form[field] || '');
        },

        validate: function (field) {
          var msg = this.rules[field](this.value(field));
          if (msg) this.errors[field] = msg; else delete this.errors[field];
          return !msg;
        },

        validateAll: function () {
          var ok = true;
          var self = this;
          ['address', 'firstName', 'lastName', 'phone', 'email'].forEach(function (f) { if (!self.validate(f)) ok = false; });
          if (!this.slot) { this.errors.slot = 'Выберите время доставки'; ok = false; }
          return ok;
        },

        focusFirstError: function () {
          var order = ['slot', 'address', 'firstName', 'lastName', 'phone', 'email'];
          for (var i = 0; i < order.length; i++) {
            if (this.errors[order[i]]) {
              var el = order[i] === 'slot' ? document.getElementById('when') : document.querySelector('[name="' + order[i] + '"]');
              if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                if (el.focus && order[i] !== 'slot') setTimeout(function () { el.focus({ preventScroll: true }); }, 300);
              }
              return;
            }
          }
        },

        submit: function () {
          var self = this;
          if (this.submitting) return;
          if (!this.validateAll()) {
            this.focusFirstError();
            return;
          }
          this.submitting = true;
          var body = {
            lastName: this.form.lastName,
            firstName: this.form.firstName,
            phone: this.$refs.phone.value,
            email: this.form.email,
            address: this.form.address,
            flat: this.form.flat,
            entrance: this.form.entrance,
            comment: this.form.comment,
            date: this.slot.date,
            hour: this.slot.hour
          };
          api('POST', '/shop/api/orders', body).then(function (res) {
            if (res.ok) {
              window.location.href = res.data.url;
              return;
            }
            self.submitting = false;
            var data = res.data || {};
            if (data.errors) self.errors = data.errors;
            if (data.error === 'slot_unavailable') {
              self.errors = { slot: 'Это время только что заняли. Выберите, пожалуйста, другое.' };
              jQuery('#delivery-slots').bravoSlots('refresh');
            }
            if (data.error === 'empty_cart') { self.goStep(1); }
            self.focusFirstError();
            if (!data.errors && data.error !== 'slot_unavailable') toastr.error(data.message || 'Не получилось оформить заказ — попробуйте ещё раз');
          }).catch(function () {
            self.submitting = false;
            toastr.error('Нет связи с сервером — проверьте интернет и попробуйте ещё раз');
          });
        }
      };
    });
  });
})();
