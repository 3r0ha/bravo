// Демо-каталог «Надув шаров» — реальные наборы с brav-o.ru/inflate/ (цены на 19.12.2026).
// Картинки скачаны в public/shop/img, чтобы демо не зависело от боевого сайта.

export const DEMO_SECTIONS = [
  { slug: 'birthday', name: 'День рождения', sort: 10 },
  { slug: 'girls', name: 'Девушкам', sort: 20 },
  { slug: 'men', name: 'Мужчинам', sort: 30 },
  { slug: 'love', name: 'Влюблённым', sort: 40 },
  { slug: 'holidays', name: 'Праздники', sort: 50 },
] as const;

export interface DemoProduct {
  slug: string;
  section: (typeof DEMO_SECTIONS)[number]['slug'];
  name: string;
  article: string;
  size: string;
  priceRub: number;
  image: string;
  sort: number;
}

export const DEMO_PRODUCTS: DemoProduct[] = [
  {
    "slug": "set-69856",
    "section": "holidays",
    "name": "Набор шаров \"Ура, девочка\" 7 в 1",
    "article": "760982-N",
    "size": "12\" - 18\"",
    "priceRub": 1589,
    "image": "/shop/static/img/69856.jpg",
    "sort": 1
  },
  {
    "slug": "set-69857",
    "section": "holidays",
    "name": "Набор шаров \"Ура, мальчик\" 7 в 1",
    "article": "760975-N",
    "size": "12\" - 18\"",
    "priceRub": 1589,
    "image": "/shop/static/img/69857.jpg",
    "sort": 2
  },
  {
    "slug": "set-90405",
    "section": "holidays",
    "name": "Набор шаров \"Спасибо за сына. Коляска\" 7 в 1",
    "article": "940509-N",
    "size": "12\" - 29\"",
    "priceRub": 1989,
    "image": "/shop/static/img/90405.jpg",
    "sort": 3
  },
  {
    "slug": "set-90403",
    "section": "holidays",
    "name": "Набор шаров \"Спасибо за дочку. Коляска\" 7 в 1",
    "article": "940493-N",
    "size": "12\" - 29\"",
    "priceRub": 1989,
    "image": "/shop/static/img/90403.jpg",
    "sort": 4
  },
  {
    "slug": "set-71808",
    "section": "holidays",
    "name": "Набор шаров \"С днем знаний Осень\" 7 в 1",
    "article": "210003-N",
    "size": "12\" - 18\"",
    "priceRub": 1589,
    "image": "/shop/static/img/71808.jpg",
    "sort": 5
  },
  {
    "slug": "set-64783",
    "section": "holidays",
    "name": "Набор шаров \"Колокольчик\" 7 в 1",
    "article": "754298-N",
    "size": "12\" - 29\"",
    "priceRub": 1679,
    "image": "/shop/static/img/64783.jpg",
    "sort": 7
  },
  {
    "slug": "set-71797",
    "section": "girls",
    "name": "Набор шаров \"Комплимент для мамы\" 8 в 1",
    "article": "2008-06-N",
    "size": "12\" - 18\"",
    "priceRub": 1669,
    "image": "/shop/static/img/71797.jpg",
    "sort": 8
  },
  {
    "slug": "set-64779",
    "section": "girls",
    "name": "Набор шаров \"Девичья вечеринка\" 7 в 1",
    "article": "224739-N",
    "size": "12\" - 18\"",
    "priceRub": 1619,
    "image": "/shop/static/img/64779.jpg",
    "sort": 9
  },
  {
    "slug": "set-67231",
    "section": "birthday",
    "name": "Набор шаров \"С Днем рождения сияющий\" 7 в 1",
    "article": "741858-N",
    "size": "12\" - 18\"",
    "priceRub": 1609,
    "image": "/shop/static/img/67231.jpg",
    "sort": 10
  },
  {
    "slug": "set-67237",
    "section": "girls",
    "name": "Набор шаров \"Пудра\" 7 в 1",
    "article": "201500RG-N",
    "size": "12\" - 18\"",
    "priceRub": 1649,
    "image": "/shop/static/img/67237.jpg",
    "sort": 11
  },
  {
    "slug": "set-67238",
    "section": "men",
    "name": "Набор шаров \"Океан\" 7 в 1",
    "article": "301500P-N",
    "size": "12\" - 18\"",
    "priceRub": 1649,
    "image": "/shop/static/img/67238.jpg",
    "sort": 12
  },
  {
    "slug": "set-67239",
    "section": "girls",
    "name": "Набор шаров \"Розовый микс\" 7 в 1",
    "article": "201500SPRS-N",
    "size": "12\" - 18\"",
    "priceRub": 1559,
    "image": "/shop/static/img/67239.jpg",
    "sort": 13
  },
  {
    "slug": "set-67241",
    "section": "love",
    "name": "Набор шаров \"Розовый и золото\" 9 в 1",
    "article": "312213-N",
    "size": "12\"/30 см",
    "priceRub": 1549,
    "image": "/shop/static/img/67241.jpg",
    "sort": 14
  },
  {
    "slug": "set-67242",
    "section": "girls",
    "name": "Набор шаров \"Эвкалипт и золото\" 9 в 1",
    "article": "312264-N",
    "size": "12\"/30 см",
    "priceRub": 1549,
    "image": "/shop/static/img/67242.jpg",
    "sort": 15
  },
  {
    "slug": "set-71798",
    "section": "men",
    "name": "Набор шаров \"Комплимент для него\" 8 в 1",
    "article": "1901-07-N",
    "size": "12\" - 18\"",
    "priceRub": 1699,
    "image": "/shop/static/img/71798.jpg",
    "sort": 16
  },
  {
    "slug": "set-71799",
    "section": "men",
    "name": "Набор шаров \"Комплимент для папы\" 8 в 1",
    "article": "2101-15-N",
    "size": "12\" - 18\"",
    "priceRub": 1649,
    "image": "/shop/static/img/71799.jpg",
    "sort": 17
  },
  {
    "slug": "set-71810",
    "section": "birthday",
    "name": "Набор шаров \"С Днем Рождения Для Нее\" 8 в 1",
    "article": "411564-N",
    "size": "12\" - 18\"",
    "priceRub": 1689,
    "image": "/shop/static/img/71810.jpg",
    "sort": 18
  },
  {
    "slug": "set-71859",
    "section": "girls",
    "name": "Набор шаров \"Волшебная на всю голову\" 7 в 1",
    "article": "741853-N",
    "size": "12\" - 18\"",
    "priceRub": 1659,
    "image": "/shop/static/img/71859.jpg",
    "sort": 19
  },
  {
    "slug": "set-71860",
    "section": "birthday",
    "name": "Набор шаров \"Любимой дочке\" 7 в 1",
    "article": "741851-N",
    "size": "12\" - 18\"",
    "priceRub": 1659,
    "image": "/shop/static/img/71860.jpg",
    "sort": 20
  },
  {
    "slug": "set-71861",
    "section": "birthday",
    "name": "Набор шаров \"Любимому сыну\" 7 в 1",
    "article": "741854-N",
    "size": "12\" - 18\"",
    "priceRub": 1609,
    "image": "/shop/static/img/71861.jpg",
    "sort": 21
  },
  {
    "slug": "set-71911",
    "section": "birthday",
    "name": "Набор шаров \"Котики С днем рождения\" 7 в 1",
    "article": "741855-N",
    "size": "12\" - 18\"",
    "priceRub": 1539,
    "image": "/shop/static/img/71911.jpg",
    "sort": 22
  },
  {
    "slug": "set-73100",
    "section": "love",
    "name": "Набор шаров \"Шелковая Легкость\" 9 в 1",
    "article": "224715-N",
    "size": "12\" - 18\"",
    "priceRub": 1729,
    "image": "/shop/static/img/73100.jpg",
    "sort": 23
  },
  {
    "slug": "set-90399",
    "section": "girls",
    "name": "Набор шаров \"Моя принцесса!\" 9 в 1",
    "article": "801329-N",
    "size": "12\" - 18\"",
    "priceRub": 1669,
    "image": "/shop/static/img/90399.jpg",
    "sort": 24
  },
  {
    "slug": "set-90401",
    "section": "birthday",
    "name": "Набор шаров \"С Юбилеем\" 7 в 1",
    "article": "763198-N",
    "size": "12\" - 18\"",
    "priceRub": 1639,
    "image": "/shop/static/img/90401.jpg",
    "sort": 25
  },
  {
    "slug": "set-90402",
    "section": "girls",
    "name": "Набор шаров \"Королева\" 7 в 1",
    "article": "227969-N",
    "size": "12\" - 18\"",
    "priceRub": 1639,
    "image": "/shop/static/img/90402.jpg",
    "sort": 26
  },
  {
    "slug": "set-90404",
    "section": "birthday",
    "name": "Набор шаров \"С днем рождения! Подарки\" 9 в 1",
    "article": "752063-N",
    "size": "12\" - 18\"",
    "priceRub": 1639,
    "image": "/shop/static/img/90404.jpg",
    "sort": 27
  },
  {
    "slug": "set-90406",
    "section": "men",
    "name": "Набор шаров \"Синий туман\" 7 в 1",
    "article": "228751-N",
    "size": "12\" - 18\"",
    "priceRub": 1619,
    "image": "/shop/static/img/90406.jpg",
    "sort": 28
  },
  {
    "slug": "set-90407",
    "section": "men",
    "name": "Набор шаров \"Футбольный мяч\" 9 в 1",
    "article": "758885-N",
    "size": "12\" - 18\"",
    "priceRub": 1649,
    "image": "/shop/static/img/90407.jpg",
    "sort": 29
  },
  {
    "slug": "set-73103",
    "section": "love",
    "name": "Набор шаров \"Сердца\" 9 в 1",
    "article": "312710-N",
    "size": "12\" - 18\"",
    "priceRub": 1719,
    "image": "/shop/static/img/73103.jpg",
    "sort": 30
  },
  {
    "slug": "set-73101",
    "section": "men",
    "name": "Набор шаров \"Защитнику\" 9 в 1",
    "article": "311507-N",
    "size": "12\" - 18\"",
    "priceRub": 1719,
    "image": "/shop/static/img/73101.jpg",
    "sort": 31
  }
];
