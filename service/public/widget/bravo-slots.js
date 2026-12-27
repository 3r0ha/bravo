/*!
 * БРАВО — выбор дня и времени доставки шаров. jQuery-плагин (jQuery 1.9+ … 3.x).
 *
 * Быстрый выбор — «Сегодня / Завтра / Послезавтра», ниже — любая дата в календаре
 * (jQuery UI Datepicker, как на brav-o.ru; если его нет — обычное поле даты браузера).
 *
 * Подключение (на любой странице с jQuery):
 *   <link rel="stylesheet" href="https://<сервис>/widget/bravo-slots.css">
 *   <script src="https://<сервис>/widget/bravo-slots.js"></script>
 *   <div id="delivery-slots"></div>
 *   $('#delivery-slots').bravoSlots({
 *     apiBase: 'https://<сервис>',     // '' — тот же домен
 *     phone: '8 (800) 250-70-23',      // необязательно: показать, когда свободного времени нет
 *     dateInput: '[name=orderDate]',   // необязательно: куда записать дату (YYYY-MM-DD)
 *     hourInput: '[name=orderHour]',   // необязательно: куда записать час начала (10…16)
 *     onChange: function (slot) {}     // slot = {date, hour, label, dayLabel, dateLabel, weekday} или null
 *   });
 *
 * Методы: $(el).bravoSlots('value') | ('refresh') | ('reset') | ('destroy')
 * Событие: $(el).on('bravoslots:change', function (e, slot) {})
 *
 * Написано на ES5 без сборки — можно положить в шаблон Битрикса как есть.
 */
(function ($) {
  'use strict';

  var NS = 'bravoSlots';
  var WEEKDAY_FULL = { 'пн': 'понедельник', 'вт': 'вторник', 'ср': 'среда', 'чт': 'четверг', 'пт': 'пятница', 'сб': 'суббота', 'вс': 'воскресенье' };
  var WEEKDAY_ACC = { 'пн': 'в понедельник', 'вт': 'во вторник', 'ср': 'в среду', 'чт': 'в четверг', 'пт': 'в пятницу', 'сб': 'в субботу', 'вс': 'в воскресенье' };
  var MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  var CHECK_ICON = '<svg class="bravo-slots__check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  var INFO_ICON = '<svg class="bravo-slots__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>';
  var CAL_ICON = '<svg class="bravo-slots__icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';
  var CHEVRON = '<svg class="bravo-slots__chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

  var DEFAULTS = {
    apiBase: '',
    phone: null,
    dateInput: null,
    hourInput: null,
    refreshInterval: 60000,
    onChange: null,
    texts: {
      dayTitle: 'День',
      timeTitle: 'Время',
      otherDate: 'Выбрать другую дату',
      changeDate: 'Другая дата',
      calendarHint: 'Серым — выходные и дни, когда свободного времени нет.',
      error: 'Не получилось загрузить время доставки.',
      retry: 'Попробовать ещё раз',
      weekend: 'В субботу и воскресенье мы не доставляем. Выберите другой день.',
      noSlots: 'На этот день свободного времени уже нет. Выберите другой день.',
      todayOver: 'На сегодня приём заказов закончился. Выберите другой день.',
      nothingAtAll: 'На ближайшие дни всё занято. Выберите дату в календаре или позвоните нам.',
      choose: 'Выберите удобный час — курьер приедет в этот интервал.',
      taken: 'Выбранное время только что заняли — выберите другое.'
    }
  };

  function plural(n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  /** Date (локальная полночь браузера) ↔ «YYYY-MM-DD» без сдвигов часового пояса */
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function toDate(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }

  function availabilityText(n, isDeliveryDay, firstLabel) {
    if (!isDeliveryDay) return 'выходной';
    if (n === 1 && firstLabel) return firstLabel;
    return n ? n + ' ' + plural(n, 'вариант', 'варианта', 'вариантов') : 'всё занято';
  }
  /** «21 декабря» → «21 дек» */
  function shortDate(label) {
    var p = String(label).split(' ');
    return p.length === 2 ? p[0] + ' ' + p[1].slice(0, 3) : label;
  }

  function BravoSlots(el, options) {
    this.$el = $(el);
    this.options = $.extend(true, {}, DEFAULTS, options);
    this.days = [];          // быстрый выбор: сегодня, завтра, послезавтра
    this.extraDay = null;    // дата, выбранная в календаре
    this.minDate = null;
    this.maxDate = null;
    this.activeDate = null;
    this.selected = null;
    this.notice = null;
    this.calendarOpen = false;
    this.calCursor = null;   // какой месяц открыт в календаре
    this.cal = {};           // дата → {available, isDeliveryDay}
    this.calLoaded = {};
    this.timer = null;
    this.init();
  }

  BravoSlots.prototype = {
    init: function () {
      var self = this;
      this.$el.addClass('bravo-slots').attr('aria-busy', 'true').html(
        '<div class="bravo-slots__skeleton" role="status" aria-label="Загружаем свободное время">' +
          '<div class="bravo-slots__days"><i></i><i></i><i></i></div>' +
          '<div class="bravo-slots__chips"><i></i><i></i><i></i><i></i></div>' +
        '</div>'
      );

      this.$el.on('click.' + NS, '.bravo-slots__day', function () {
        self.activeDate = String($(this).data('date'));
        self.calendarOpen = false;
        self.render();
        self.$el.find('.bravo-slots__day.is-active').trigger('focus');
      });
      this.$el.on('click.' + NS, '.bravo-slots__other-btn', function () {
        self.calendarOpen = !self.calendarOpen;
        self.render();
      });
      this.$el.on('click.' + NS, '.bravo-slots__chip', function () {
        self.select(self.activeDate, parseInt($(this).data('hour'), 10));
        self.$el.find('.bravo-slots__chip.is-selected').trigger('focus');
      });
      this.$el.on('change.' + NS, '.bravo-slots__native-date', function () {
        if (this.value) self.pickDate(this.value);
      });
      // Стрелки ← → перемещают фокус между днями и между интервалами
      this.$el.on('keydown.' + NS, '.bravo-slots__day, .bravo-slots__chip', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        var $items = $(this).parent().children('button');
        var i = $items.index(this) + (e.key === 'ArrowRight' ? 1 : -1);
        if (i >= 0 && i < $items.length) { e.preventDefault(); $items.eq(i).trigger('focus'); }
      });
      this.$el.on('click.' + NS, '.bravo-slots__retry', function () { self.refresh(); });

      // Обновляем, когда покупатель возвращается на вкладку и по таймеру:
      // менеджер мог открыть новое время, а кто-то — занять выбранное.
      $(window).on('focus.' + NS, function () { self.refresh(); });
      if (this.options.refreshInterval > 0) {
        this.timer = setInterval(function () { if (!self.calendarOpen) self.refresh(); }, this.options.refreshInterval);
      }
      this.refresh();
    },

    api: function (path) {
      return $.ajax({ url: this.options.apiBase + path, dataType: 'json', cache: false, timeout: 10000 });
    },

    refresh: function () {
      var self = this;
      var requests = [this.api('/api/v1/slots')];
      if (this.extraDay) requests.push(this.api('/api/v1/slots?date=' + this.extraDay.date));
      this.calLoaded = {}; // занятость дней в календаре тоже могла измениться
      return $.when.apply($, requests).done(function (first, second) {
        var quick = requests.length > 1 ? first[0] : first;
        self.days = (quick && quick.days) || [];
        self.minDate = quick.minDate || (self.days[0] && self.days[0].date);
        self.maxDate = quick.maxDate || null;
        if (requests.length > 1) self.extraDay = second[0].days[0] || null;
        self.$el.attr('aria-busy', 'false');
        self.reconcile();
        self.render();
      }).fail(function (xhr) {
        if (xhr && xhr.status === 404 && self.extraDay) { // выбранная дата больше не доступна (например, наступила)
          self.extraDay = null;
          self.refresh();
          return;
        }
        if (self.days.length) return; // что-то уже показано — не ломаем экран из-за сбоя фонового обновления
        self.$el.attr('aria-busy', 'false').empty().append(
          $('<div class="bravo-slots__empty bravo-slots__empty--error" role="alert"></div>')
            .append($('<span></span>').text(self.options.texts.error + ' '))
            .append($('<button type="button" class="bravo-slots__retry"></button>').text(self.options.texts.retry))
        );
      });
    },

    /** Дата из календаря: загружаем её время и делаем активной. */
    pickDate: function (date) {
      var self = this;
      this.calendarOpen = false;
      if (this.isQuick(date)) {
        this.activeDate = date;
        this.render();
        return;
      }
      this.api('/api/v1/slots?date=' + date).done(function (data) {
        self.extraDay = data.days[0];
        self.activeDate = date;
        self.render();
        self.$el.find('.bravo-slots__chips button').first().trigger('focus');
      });
    },

    isQuick: function (date) {
      for (var i = 0; i < this.days.length; i++) if (this.days[i].date === date) return true;
      return false;
    },

    /** После обновления: выбранное время могли занять, активный день мог смениться. */
    reconcile: function () {
      if (this.extraDay && this.isQuick(this.extraDay.date)) this.extraDay = null;
      if (this.selected && !this.findSlot(this.selected.date, this.selected.hour)) {
        this.selected = null;
        this.notice = this.options.texts.taken;
        this.emit();
      }
      if (this.selected) {
        this.activeDate = this.selected.date;
        return;
      }
      if (!this.findDay(this.activeDate)) {
        var first = null;
        $.each(this.days, function (_, d) { if (!first && d.slots.length) first = d; });
        this.activeDate = (first || this.days[0] || {}).date || null;
      }
    },

    findDay: function (date) {
      for (var i = 0; i < this.days.length; i++) if (this.days[i].date === date) return this.days[i];
      if (this.extraDay && this.extraDay.date === date) return this.extraDay;
      return null;
    },

    findSlot: function (date, hour) {
      var day = this.findDay(date);
      if (!day) return null;
      for (var i = 0; i < day.slots.length; i++) if (day.slots[i].hour === hour) return day.slots[i];
      return null;
    },

    /** «12 января 2027» — год, если дата не в текущем году */
    longDate: function (day) {
      var year = day.date.slice(0, 4);
      return day.dateLabel + (this.minDate && this.minDate.slice(0, 4) !== year ? ' ' + year : '');
    },

    select: function (date, hour) {
      var day = this.findDay(date);
      var slot = this.findSlot(date, hour);
      if (!day || !slot) return;
      this.selected = { date: date, hour: hour, label: slot.label, dayLabel: day.label, dateLabel: this.longDate(day), weekday: day.weekday };
      this.notice = null;
      this.render();
      this.emit();
    },

    reset: function () {
      this.selected = null;
      this.notice = null;
      this.render();
      this.emit();
    },

    emit: function () {
      var o = this.options;
      if (o.dateInput) $(o.dateInput).val(this.selected ? this.selected.date : '');
      if (o.hourInput) $(o.hourInput).val(this.selected ? this.selected.hour : '');
      this.$el.trigger('bravoslots:change', [this.selected]);
      if (typeof o.onChange === 'function') o.onChange.call(this.$el[0], this.selected);
    },

    // ---------- календарь ----------

    loadMonth: function (year, month) {
      var self = this;
      var key = year + '-' + pad(month);
      if (this.calLoaded[key]) return;
      this.calLoaded[key] = true;
      var last = new Date(year, month, 0).getDate();
      this.api('/api/v1/calendar?from=' + key + '-01&to=' + key + '-' + pad(last)).done(function (data) {
        $.each(data.days || [], function (_, d) { self.cal[d.date] = d; });
        self.$el.find('.bravo-slots__calendar').filter(function () { return $(this).hasClass('hasDatepicker'); }).datepicker('refresh');
      }).fail(function () { self.calLoaded[key] = false; });
    },

    dayState: function (d) {
      var info = this.cal[ymd(d)];
      if (!info) return [false, 'is-unknown', ''];
      if (info.available > 0) return [true, 'is-available', availabilityText(info.available, true)];
      if (!info.isDeliveryDay) return [false, 'is-weekend', 'Выходной — доставки нет'];
      return [false, 'is-full', 'Свободного времени нет'];
    },

    mountCalendar: function ($cal) {
      var self = this;
      if (!$.fn.datepicker) {
        // Нет jQuery UI — обычное поле даты браузера
        $cal.append(
          $('<input type="date" class="bravo-slots__native-date">')
            .attr('min', this.minDate).attr('max', this.maxDate).attr('aria-label', 'Дата доставки')
            .val(this.extraDay ? this.extraDay.date : '')
        );
        return;
      }
      var start = this.calCursor || toDate(this.extraDay ? this.extraDay.date : this.activeDate || this.minDate);
      this.loadMonth(start.getFullYear(), start.getMonth() + 1);
      $cal.datepicker({
        firstDay: 1,
        dateFormat: 'yy-mm-dd',
        minDate: toDate(this.minDate),
        maxDate: this.maxDate ? toDate(this.maxDate) : null,
        defaultDate: start,
        monthNames: MONTHS,
        monthNamesShort: MONTHS,
        dayNames: ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'],
        dayNamesMin: ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'],
        prevText: 'Предыдущий месяц',
        nextText: 'Следующий месяц',
        showOtherMonths: true,
        selectOtherMonths: false,
        beforeShowDay: function (d) { return self.dayState(d); },
        onChangeMonthYear: function (y, m) {
          self.calCursor = new Date(y, m - 1, 1);
          self.loadMonth(y, m);
        },
        onSelect: function (dateText) { self.pickDate(dateText); }
      });
      if (this.activeDate) $cal.datepicker('setDate', toDate(this.activeDate));
    },

    // ---------- отрисовка ----------

    render: function () {
      var self = this;
      var t = this.options.texts;
      var $root = $('<div class="bravo-slots__inner"></div>');
      var anySlots = false;
      $.each(this.days, function (_, d) { if (d.slots.length) anySlots = true; });

      // Быстрый выбор
      $root.append($('<div class="bravo-slots__title"></div>').text(t.dayTitle));
      var $days = $('<div class="bravo-slots__days" role="tablist"></div>').attr('aria-label', 'День доставки');
      $.each(this.days, function (_, d) {
        var active = d.date === self.activeDate;
        var $day = $('<button type="button" class="bravo-slots__day" role="tab"></button>')
          .attr('data-date', d.date)
          .attr('aria-selected', active ? 'true' : 'false')
          .attr('tabindex', active ? '0' : '-1')
          .toggleClass('is-active', active)
          .toggleClass('is-off', !d.isDeliveryDay || !d.slots.length);
        $day.append($('<span class="bravo-slots__day-name"></span>').text(d.label));
        $day.append($('<span class="bravo-slots__day-date"></span>')
          .append($('<span class="bravo-slots__full"></span>').text(d.weekday + ', ' + d.dateLabel))
          .append($('<span class="bravo-slots__short"></span>').text(d.weekday + ', ' + shortDate(d.dateLabel))));
        $day.append($('<span class="bravo-slots__day-avail"></span>').text(
          availabilityText(d.slots.length, d.isDeliveryDay, d.slots[0] && d.slots[0].label)
        ));
        $days.append($day);
      });
      $root.append($days);

      // Любая другая дата
      var extraActive = !!(this.extraDay && this.extraDay.date === this.activeDate);
      var $other = $('<div class="bravo-slots__other"></div>');
      var $btn = $('<button type="button" class="bravo-slots__other-btn"></button>')
        .attr('aria-expanded', this.calendarOpen ? 'true' : 'false')
        .toggleClass('is-active', extraActive)
        .toggleClass('is-open', this.calendarOpen)
        .append(CAL_ICON);
      if (extraActive) {
        var ed = this.extraDay;
        $btn.append($('<span class="bravo-slots__other-text"></span>')
          .append($('<b></b>').text(cap(WEEKDAY_FULL[ed.weekday] || ed.weekday) + ', ' + this.longDate(ed)))
          .append($('<span class="bravo-slots__day-avail"></span>').text(
            availabilityText(ed.slots.length, ed.isDeliveryDay, ed.slots[0] && ed.slots[0].label)
          )));
        $btn.append($('<span class="bravo-slots__other-change"></span>').text(t.changeDate));
      } else {
        $btn.append($('<span class="bravo-slots__other-text"></span>').append($('<b></b>').text(t.otherDate)));
      }
      $btn.append(CHEVRON);
      $other.append($btn);
      var $cal = null;
      if (this.calendarOpen) {
        $cal = $('<div class="bravo-slots__calendar"></div>');
        $other.append($('<div class="bravo-slots__calendar-wrap"></div>')
          .append($cal)
          .append($('<p class="bravo-slots__calendar-hint"></p>').text(t.calendarHint)));
      }
      $root.append($other);

      // Время
      var day = this.findDay(this.activeDate);
      $root.append($('<div class="bravo-slots__title"></div>').text(t.timeTitle));
      var empty = null;
      var nothing = t.nothingAtAll + (this.options.phone ? ' Телефон: ' + this.options.phone : '');
      if (!day) empty = nothing;
      else if (!day.isDeliveryDay) empty = t.weekend;
      else if (!day.slots.length) empty = !anySlots && !extraActive ? nothing : day.label === 'Сегодня' ? t.todayOver : t.noSlots;

      if (empty) {
        $root.append($('<div class="bravo-slots__empty"></div>').append(INFO_ICON).append($('<span></span>').text(empty)));
      } else {
        var $chips = $('<div class="bravo-slots__chips" role="radiogroup"></div>').attr('aria-label', 'Время доставки');
        $.each(day.slots, function (_, s) {
          var checked = !!(self.selected && self.selected.date === day.date && self.selected.hour === s.hour);
          $chips.append(
            $('<button type="button" class="bravo-slots__chip" role="radio"></button>')
              .attr('data-hour', s.hour)
              .attr('aria-checked', checked ? 'true' : 'false')
              .toggleClass('is-selected', checked)
              .append(checked ? $(CHECK_ICON) : null)
              .append($('<span></span>').text(s.label))
          );
        });
        $root.append($chips);
      }

      // Итог выбора — как плашка «Доставка: понедельник, 21 декабря, 09:00–12:00.» на сайте
      var $note = $('<div class="bravo-slots__note" role="status" aria-live="polite"></div>');
      if (this.selected) {
        var s = this.selected;
        $note.addClass('is-set').append(CHECK_ICON).append($('<span></span>').text(
          'Привезём ' + (WEEKDAY_ACC[s.weekday] || s.weekday) + ', ' + s.dateLabel + ', с ' + s.label.replace('–', ' до ')
        ));
      } else if (this.notice) {
        $note.addClass('is-warning').append(INFO_ICON).append($('<span></span>').text(this.notice));
      } else {
        $note.addClass('is-muted').append(INFO_ICON).append($('<span></span>').text(t.choose));
      }
      $root.append($note);

      this.$el.empty().append($root);
      if ($cal) this.mountCalendar($cal);
    },

    destroy: function () {
      clearInterval(this.timer);
      $(window).off('.' + NS);
      this.$el.off('.' + NS).removeData(NS).removeClass('bravo-slots').empty();
    }
  };

  $.fn.bravoSlots = function (method) {
    if (typeof method === 'string') {
      var inst = this.first().data(NS);
      if (!inst) return undefined;
      if (method === 'value') return inst.selected;
      if (method === 'refresh') return inst.refresh();
      if (method === 'reset') return inst.reset();
      if (method === 'destroy') return inst.destroy();
      return undefined;
    }
    var options = method;
    return this.each(function () {
      if (!$.data(this, NS)) $.data(this, NS, new BravoSlots(this, options));
    });
  };
})(jQuery);
