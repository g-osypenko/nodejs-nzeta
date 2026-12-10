import type { Lang } from './i18n';

/**
 * Guides shown on /guides. Placeholders until the real guides are uploaded — then this list (or a
 * CMS/markdown source) is replaced; the page only needs `slug`, a title and blocks per language.
 * A block is a paragraph of text or a video (a file in web/public/media/ or an embed URL).
 */
export type GuideBlock =
  | { kind: 'text'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'steps'; items: string[] }
  | { kind: 'warning'; text: string }
  | { kind: 'video'; src: string | null; caption?: string };

/** Also shown, folded, in the crypto block of the order page. */
export const CRYPTO_GUIDE_SLUG = 'pay-with-crypto';

export interface Guide {
  slug: string;
  title: Record<Lang, string>;
  blocks: Record<Lang, GuideBlock[]>;
}

export const GUIDES: readonly Guide[] = [
  {
    slug: 'getting-started',
    title: { uk: 'Перші кроки', ru: 'Первые шаги', en: 'Getting started' },
    blocks: {
      uk: [
        { kind: 'video', src: null },
        {
          kind: 'text',
          text: 'Купіть ліцензію, завантажте програму й увійдіть кодом з пошти. Під час першого запуску ключ прив’яжеться до цього пристрою.',
        },
      ],
      ru: [
        { kind: 'video', src: null },
        {
          kind: 'text',
          text: 'Купите лицензию, скачайте программу и войдите кодом из почты. При первом запуске ключ привяжется к этому устройству.',
        },
      ],
      en: [
        { kind: 'video', src: null },
        {
          kind: 'text',
          text: 'Buy a license, download the app and sign in with the code from your email. On first launch the key binds to this device.',
        },
      ],
    },
  },
  {
    slug: CRYPTO_GUIDE_SLUG,
    title: {
      uk: 'Оплата криптою, якщо її немає',
      ru: 'Оплата криптой, если её нет',
      en: 'Paying with crypto if you have none',
    },
    blocks: {
      uk: [
        {
          kind: 'text',
          text: 'USDT — найнадійніший спосіб оплати з України, Казахстану й більшості країн СНД: картки там часто не проходять. Нижче шлях через P2P на біржі Bybit (на Binance майже так само): гривні → USDT → оплата на сайті. Уперше це 15–30 хвилин, далі — кілька хвилин.',
        },
        {
          kind: 'heading',
          text: '1. Реєстрація на біржі',
        },
        {
          kind: 'steps',
          items: [
            'Зареєструйтеся на Bybit або Binance.',
            'Пройдіть верифікацію (документ і селфі): без неї P2P недоступний.',
          ],
        },
        {
          kind: 'heading',
          text: '2. Купівля USDT за гривні (P2P)',
        },
        {
          kind: 'steps',
          items: [
            'Відкрийте P2P → «Купити» → монета USDT, валюта — ваша (UAH, KZT…).',
            'Беріть трохи більше за ціну тарифу: біржа візьме комісію за виведення. Для тарифу за $11 — приблизно 12–13 USDT.',
            'Оберіть продавця із сотнями угод і високим відсотком виконання, порівняйте курс у кількох.',
            'Переведіть гроші на картку продавця з тим ім’ям, що вказане в угоді, і лише після цього натисніть «Оплачено».',
            'Продавець відпустить USDT — вони з’являться на рахунку «Фінансування» (Funding).',
          ],
        },
        {
          kind: 'warning',
          text: 'Купуйте саме USDT (Tether). USDTB, USDT.E та інші схожі назви — інші монети, ми їх не приймаємо. Не домовляйтеся з продавцем поза біржею і не платіть на картку з чужим ім’ям.',
        },
        {
          kind: 'heading',
          text: '3. Рахунок на сайті',
        },
        {
          kind: 'steps',
          items: [
            'Оберіть тариф → «Купити». У блоці «або криптою» оберіть USDT і мережу Polygon. Якщо біржа не виводить у Polygon — BNB Chain.',
            'Сайт покаже адресу й точну суму. Рахунок діє 30 хвилин: відкривайте його, коли USDT уже на біржі.',
          ],
        },
        {
          kind: 'heading',
          text: '4. Виведення з біржі на адресу рахунку',
        },
        {
          kind: 'steps',
          items: [
            '«Активи» → «Вивести» → «Ончейн» → USDT.',
            'Вставте адресу з рахунку (кнопкою «Копіювати») і оберіть ту саму мережу, що в рахунку.',
            'Вкажіть суму так, щоб у рядку «Отримувач отримає» було не менше суми рахунку.',
            'Підтвердьте виведення кодом із пошти або застосунку.',
          ],
        },
        {
          kind: 'warning',
          text: 'Мережа виведення має збігатися з мережею рахунку. USDT, надіслані в іншій мережі, не дійдуть.',
        },
        {
          kind: 'heading',
          text: '5. Готово',
        },
        {
          kind: 'text',
          text: 'Зазвичай за 2–5 хвилин сторінка замовлення покаже ключ, а на пошту прийде лист із ним. Надіслали менше — доплатіть на ту саму адресу. Якщо щось пішло не так, напишіть у Discord і вкажіть номер замовлення.',
        },
      ],
      ru: [
        {
          kind: 'text',
          text: 'USDT — самый надёжный способ оплаты из России, Украины, Казахстана и большинства стран СНГ: карты там часто не проходят. Ниже путь через P2P на бирже Bybit (на Binance почти так же): рубли, гривны или тенге → USDT → оплата на сайте. В первый раз это 15–30 минут, дальше — несколько минут.',
        },
        {
          kind: 'heading',
          text: '1. Регистрация на бирже',
        },
        {
          kind: 'steps',
          items: [
            'Зарегистрируйтесь на Bybit или Binance.',
            'Пройдите верификацию (документ и селфи): без неё P2P недоступен.',
          ],
        },
        {
          kind: 'heading',
          text: '2. Покупка USDT за вашу валюту (P2P)',
        },
        {
          kind: 'steps',
          items: [
            'Откройте P2P → «Купить» → монета USDT, валюта — ваша (RUB, UAH, KZT…).',
            'Берите чуть больше цены тарифа: биржа возьмёт комиссию за вывод. Для тарифа за $11 — примерно 12–13 USDT.',
            'Выберите продавца с сотнями сделок и высоким процентом исполнения, сравните курс у нескольких.',
            'Переведите деньги на карту продавца с тем именем, что указано в сделке, и только после этого нажмите «Оплачено».',
            'Продавец отпустит USDT — они появятся на счёте «Финансирование» (Funding).',
          ],
        },
        {
          kind: 'warning',
          text: 'Покупайте именно USDT (Tether). USDTB, USDT.E и другие похожие названия — другие монеты, мы их не принимаем. Не договаривайтесь с продавцом вне биржи и не платите на карту с чужим именем.',
        },
        {
          kind: 'heading',
          text: '3. Счёт на сайте',
        },
        {
          kind: 'steps',
          items: [
            'Выберите тариф → «Купить». В блоке «или криптой» выберите USDT и сеть Polygon. Если биржа не выводит в Polygon — BNB Chain.',
            'Сайт покажет адрес и точную сумму. Счёт действует 30 минут: открывайте его, когда USDT уже на бирже.',
          ],
        },
        {
          kind: 'heading',
          text: '4. Вывод с биржи на адрес счёта',
        },
        {
          kind: 'steps',
          items: [
            '«Активы» → «Вывести» → «Ончейн» → USDT.',
            'Вставьте адрес из счёта (кнопкой «Копировать») и выберите ту же сеть, что в счёте.',
            'Укажите сумму так, чтобы в строке «Получатель получит» было не меньше суммы счёта.',
            'Подтвердите вывод кодом из почты или приложения.',
          ],
        },
        {
          kind: 'warning',
          text: 'Сеть вывода должна совпадать с сетью счёта. USDT, отправленные в другой сети, не дойдут.',
        },
        {
          kind: 'heading',
          text: '5. Готово',
        },
        {
          kind: 'text',
          text: 'Обычно за 2–5 минут страница заказа покажет ключ, а на почту придёт письмо с ним. Отправили меньше — доплатите на тот же адрес. Если что-то пошло не так, напишите в Discord и укажите номер заказа.',
        },
      ],
      en: [
        {
          kind: 'text',
          text: 'USDT is the most reliable way to pay from Ukraine, Kazakhstan and most CIS countries: cards often do not go through there. Below is the way through P2P on the Bybit exchange (Binance is almost the same): local money → USDT → payment on the site. The first time takes 15–30 minutes, later a few minutes.',
        },
        {
          kind: 'heading',
          text: '1. Sign up on an exchange',
        },
        {
          kind: 'steps',
          items: [
            'Sign up on Bybit or Binance.',
            'Pass verification (an ID and a selfie): P2P is not available without it.',
          ],
        },
        {
          kind: 'heading',
          text: '2. Buy USDT for your currency (P2P)',
        },
        {
          kind: 'steps',
          items: [
            'Open P2P → “Buy” → coin USDT, currency — yours (UAH, KZT…).',
            'Take a bit more than the plan price: the exchange charges a withdrawal fee. For an $11 plan, about 12–13 USDT.',
            'Pick a seller with hundreds of trades and a high completion rate; compare the rate of several.',
            'Send the money to the seller’s card in the name shown in the trade, and only then press “Paid”.',
            'The seller releases the USDT — it appears in your Funding account.',
          ],
        },
        {
          kind: 'warning',
          text: 'Buy exactly USDT (Tether). USDTB, USDT.E and other look-alike names are different coins; we do not accept them. Do not deal with the seller outside the exchange and do not pay to a card in another name.',
        },
        {
          kind: 'heading',
          text: '3. The invoice on the site',
        },
        {
          kind: 'steps',
          items: [
            'Choose a plan → “Buy”. In the “or pay with crypto” block choose USDT and the Polygon network. If the exchange does not withdraw to Polygon, use BNB Chain.',
            'The site shows the address and the exact amount. The invoice lives 30 minutes: open it when the USDT is already on the exchange.',
          ],
        },
        {
          kind: 'heading',
          text: '4. Withdraw from the exchange to the invoice address',
        },
        {
          kind: 'steps',
          items: [
            'Assets → Withdraw → On-chain → USDT.',
            'Paste the address from the invoice (with the “Copy” button) and choose the same network as the invoice.',
            'Enter an amount so that “Amount received” is at least the invoice amount.',
            'Confirm the withdrawal with the code from your email or app.',
          ],
        },
        {
          kind: 'warning',
          text: 'The withdrawal network must match the invoice network. USDT sent on another network does not arrive.',
        },
        {
          kind: 'heading',
          text: '5. Done',
        },
        {
          kind: 'text',
          text: 'Usually within 2–5 minutes the order page shows your key and an email with it arrives. Sent too little? Top up to the same address. If anything goes wrong, write on Discord and give your order number.',
        },
      ],
    },
  },
  {
    slug: 'configs',
    title: { uk: 'Конфіги', ru: 'Конфиги', en: 'Configs' },
    blocks: {
      uk: [
        {
          kind: 'text',
          text: 'Конфіг — це .json з налаштуваннями програми. Збережіть його в кабінеті, і він буде доступний на будь-якому вашому пристрої.',
        },
        { kind: 'video', src: null },
      ],
      ru: [
        {
          kind: 'text',
          text: 'Конфиг — это .json с настройками программы. Сохраните его в кабинете, и он будет доступен на любом вашем устройстве.',
        },
        { kind: 'video', src: null },
      ],
      en: [
        {
          kind: 'text',
          text: 'A config is a .json with the app settings. Save it in your account and it is available on any of your devices.',
        },
        { kind: 'video', src: null },
      ],
    },
  },
  {
    slug: 'new-device',
    title: { uk: 'Новий пристрій', ru: 'Новое устройство', en: 'New device' },
    blocks: {
      uk: [
        {
          kind: 'text',
          text: 'Ліцензія працює на одному пристрої. Щоб перенести її, напишіть у підтримку — ми скинемо прив’язку.',
        },
      ],
      ru: [
        {
          kind: 'text',
          text: 'Лицензия работает на одном устройстве. Чтобы перенести её, напишите в поддержку — мы сбросим привязку.',
        },
      ],
      en: [
        {
          kind: 'text',
          text: 'A license works on one device. To move it, contact support — we will reset the binding.',
        },
      ],
    },
  },
];
