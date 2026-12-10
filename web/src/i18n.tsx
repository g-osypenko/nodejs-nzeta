import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

/**
 * Interface language: Ukrainian, Russian and English. The choice is kept in localStorage (a
 * per-visitor convenience; without storage the page still works and falls back to the browser
 * language). Every string of the UI lives here — pages never hard-code text.
 */
export type Lang = 'uk' | 'ru' | 'en';
export const LANGS: readonly Lang[] = ['uk', 'ru', 'en'];

const uk = {
  locale: 'uk-UA',
  nav: {
    guides: 'Гайди',
    plans: 'Тарифи',
    licenses: 'Мої ліцензії',
    account: 'Кабінет',
    signIn: 'Увійти',
    signOut: 'Вийти',
    admin: 'Адмінка',
  },
  support: 'Підтримка',
  supportNote: 'Питання, баги, ідеї — пишіть нам у Discord.',
  langLabel: 'Мова',
  hero: {
    title: 'Neural Zeta · AI CV tracking engine',
    lead: 'Купуєте ключ, запускаєте програму — і вона працює на вашому пристрої. Без паролів: вхід кодом з пошти.',
    cta: 'Обрати тариф',
    scroll: 'Гортайте',
  },
  showcase: {
    soon: 'Відео з роботою програми — незабаром',
  },
  menu: {
    title: 'Інтерактивне меню',
    soon: 'Тут з’явиться інтерактивне меню — незабаром',
  },
  plans: {
    title: 'Тарифи',
    lead: 'Ліцензія прив’язується до пристрою (HWID) під час першого запуску. Строк іде від активації, а не від покупки.',
    trialBefore: 'Хочете спершу спробувати?',
    trialLink: 'Відкрийте тікет у нашому Discord',
    trialAfter: '— і отримаєте безкоштовний ключ Ready Engine на 1 день.',
    names: {
      'engine-monthly': 'Engine · місяць',
      'engine-quarterly': 'Engine · квартал',
      'ready-monthly': 'Ready Engine · місяць',
      'ready-quarterly': 'Ready Engine · квартал',
      monthly: 'Місяць',
      quarterly: 'Квартал',
      yearly: 'Рік',
    } as Record<string, string>,
    tiers: { ENGINE: 'Engine', READY_ENGINE: 'Ready Engine' },
    period: 'Строк',
    month: 'Місяць',
    quarter: 'Квартал',
    perMonth: (price: string): string => `≈ ${price} на місяць`,
    save: (pct: number): string => `вигода ${pct} %`,
    days: (n: number): string => `${n} днів після активації`,
    lifetime: 'Назавжди',
    soon: 'Скоро',
    lifetimeNote: 'Одна оплата без продовжень. Готуємо умови.',
    buy: 'Купити',
    buying: 'Створюємо замовлення…',
    readyIncludes:
      'З Ready Engine ви отримуєте всі наші готові кастомні моделі і можливість завантажувати власні.',
    allModels: 'Входять усі готові моделі, лоадер завантажить їх сам:',
    modelSoon: 'скоро',
    engineOnly:
      'Ви купуєте лише Engine, без готових кастомних моделей: свої моделі доведеться принести самостійно.',
    toPayment: 'Перейти до оплати',
    back: 'Назад',
  },
  admin: {
    title: 'Адмінка',
    onlyAdmin: 'Ця сторінка лише для адміністратора.',
    tabs: {
      orders: 'Замовлення',
      licenses: 'Ключі',
      issue: 'Видати ключ',
      refunds: 'До повернення',
    },
    search: 'Знайти',
    searchOrders: 'Ключ або пошта покупця',
    ownerEmail: 'Пошта покупця',
    anyStatus: 'будь-який стан',
    empty: 'Нічого не знайдено.',
    colCreated: 'Створено',
    colBuyer: 'Покупець',
    colPlan: 'Тариф',
    colAmount: 'Сума',
    colStatus: 'Стан',
    colKey: 'Ключ',
    colReceived: 'Надійшло',
    colOwner: 'Власник',
    colProduct: 'Продукт',
    colDevice: 'Пристрій (HWID)',
    colValid: 'Діє до',
    colActions: 'Дії',
    colRefunded: 'повернуто',
    orderStatus: {
      PENDING: 'очікує оплати',
      PAID: 'оплачено',
      FAILED: 'не вдалось',
    } as Record<string, string>,
    open: 'Відкрити',
    close: 'Закрити',
    orderTitle: 'Замовлення',
    paidAt: 'оплачено',
    license: 'Ліцензія',
    noLicense: 'Ліцензії ще немає: замовлення не оплачене.',
    invoices: 'Рахунки й транзакції',
    noInvoices: 'Рахунків немає.',
    card: 'Картка',
    remaining: 'лишилось',
    invoiceStatus: {
      PAID: 'оплатив замовлення',
      EXTRA: 'до повернення',
      AWAITING: 'очікує',
      PARTIAL: 'частково',
      EXPIRED: 'прострочений',
    } as Record<string, string>,
    ban: 'Заблокувати',
    resetHwid: 'Скинути HWID',
    confirmBan: (key: string): string => `Заблокувати ключ ${key}? Лоадер перестане його приймати.`,
    confirmReset: (key: string): string =>
      `Скинути прив’язку ключа ${key}? Його можна буде активувати на іншому пристрої, строк не зміниться.`,
    issueOwner: 'Кому',
    noOwner: 'Без власника',
    noOwnerNote: 'ключі передасте самі; можна кілька одразу',
    keysCount: (n: number): string => `ключів: ${n}`,
    chooseOwnerFirst: 'Спершу оберіть, кому видати ключ.',
    days: 'Днів від активації',
    issue: 'Видати ключ',
    issueMany: (n: number): string => `Видати ключів: ${n}`,
    issued: 'Видано ключ',
    issuedMany: (n: number): string => `Видано ключів: ${n}`,
    count: 'Скільки ключів (до 100)',
    download: 'Завантажити .txt',
    refundsNote:
      'Гроші, що прийшли на закрите замовлення або понад суму рахунку. Повернули їх зі свого гаманця — позначте тут.',
    minExtra: 'Від суми, USDT',
    nothingToRefund: 'Повертати нічого.',
    toRefund: 'повернути',
    overpaid: 'переплата',
    wholeAmount: 'усе отримане (зайвий рахунок)',
    openOrder: 'відкрити замовлення',
    txFrom: 'Транзакції (відправника видно в блок-експлорері):',
    markRefunded: 'Позначити повернення',
    refundAmount: (extra: string): string => `Сума (порожньо = ${extra})`,
    refundNote: 'Нотатка, напр. txid повернення',
    save: 'Зберегти',
  },
  loading: 'Завантаження…',
  login: {
    title: 'Вхід',
    email: 'Email',
    code: 'Код із листа',
    sent: (email: string): string =>
      `Ми надіслали на ${email} лист із кодом і посиланням для входу. Код діє 10 хвилин.`,
    send: 'Надіслати код',
    submit: 'Увійти',
    wait: 'Зачекайте…',
    resendIn: (s: number): string => `Надіслати код ще раз через ${s} с`,
    resend: 'Надіслати код ще раз',
    otherEmail: 'Інший email',
    noPassword: 'Пароль не потрібен. Якщо акаунта ще немає, ми його створимо.',
    checkingLink: 'Перевіряємо посилання…',
    noToken: 'У посиланні немає коду входу. Відкрийте посилання з листа ще раз.',
    newCode: 'Отримати новий код',
  },
  download: 'Завантажити лоадер',
  licenses: {
    title: 'Мої ліцензії',
    downloadHint:
      'Запустіть NeuralZeta_Loader.exe і введіть ключ: він встановить і запустить програму.',
    empty: 'Ліцензій ще немає —',
    choosePlan: 'оберіть тариф',
    key: 'Ключ',
    tier: 'Тариф',
    state: 'Стан',
    device: 'Пристрій (HWID)',
    activated: 'Активовано',
    validUntil: 'Діє до',
    afterActivation: (n: number): string => `${n} дн. від активації`,
    status: {
      UNACTIVATED: 'не активована',
      ACTIVE: 'активна',
      EXPIRED: 'прострочена',
      BANNED: 'заблокована',
    },
  },
  order: {
    title: 'Замовлення',
    summary: 'Тариф',
    created: 'створено',
    pending: 'очікує оплати',
    payByCard: 'Оплатити карткою',
    cardNote: 'Visa, Mastercard, Apple Pay, Google Pay та інші.',
    cardRegions:
      'Картку приймають не в усіх країнах: сервіси з позначкою USA чи EU/EEA — лише для акаунтів звідти. З України, Казахстану та більшості країн СНД карткою зараз, найімовірніше, не вийде: оплатіть криптою (USDT або USDC), купити її можна, наприклад, на Binance P2P.',
    cardAny: 'Visa / Mastercard',
    cardTitle: 'Оплата карткою',
    cardChoose:
      'Оберіть платіжний сервіс. У кожного своя комісія, вона вже входить у ціну. Відкриється сторінка сервісу.',
    cardNone:
      'Зараз жоден платіжний сервіс не приймає цю суму. Оплатіть криптою або спробуйте пізніше.',
    cardStarted: (amount: string): string =>
      `Оплату карткою розпочато: $${amount}. Якщо вже заплатили, ключ з’явиться тут, щойно провайдер підтвердить оплату (зазвичай кілька хвилин).`,
    cardAgain: 'Обрати сервіс ще раз',
    cardPartial: (received: string, amount: string): string =>
      `Від провайдера надійшло ${received} з $${amount}: цього замало, щоб видати ключ.`,
    orCrypto: 'або криптою',
    payHelp: 'Не виходить оплатити? Допоможемо',
    noCrypto: 'Немає крипти? Покрокова інструкція: як купити USDT і оплатити',
    payHelpLink: 'в Discord',
    pendingNote:
      'Оберіть мережу й монету (USDT або USDC): покажемо адресу й точну суму. Ключ з’явиться тут сам.',
    payWith: 'Мережа й монета',
    paymentsOff:
      'Оплата тимчасово недоступна. Замовлення збережено: поверніться сюди трохи згодом.',
    networkNames: {
      trc20_usdt: 'TRON (TRC-20)',
      bep20_usdt: 'BNB Chain (BEP-20)',
      bep20_usdc: 'BNB Chain (BEP-20)',
      polygon_usdt: 'Polygon',
      polygon_usdc: 'Polygon',
      sol_usdt: 'Solana',
      sol_usdc: 'Solana',
      ton_usdt: 'TON',
    } as Record<string, string>,
    higherFee: 'вища комісія',
    tronNote:
      'У TRON комісія мережі вища, ніж в інших (вона вже в сумі), а менше 10 USDT за раз провайдер не пересилає. Надішліть усю суму одним переказом.',
    tronTopUp:
      'У TRON менше 10 USDT за раз провайдер не пересилає. Якщо доплата менша, напишіть у підтримку з номером замовлення — допоможемо.',
    send: 'Надішліть рівно',
    to: 'на адресу',
    copy: 'Копіювати',
    copied: 'Скопійовано',
    onlyNetwork: (network: string, token: string): string =>
      `Лише ${token} у мережі ${network}. Інша монета чи інша мережа не дійдуть, навіть якщо адреса підходить.`,
    feesNote:
      'У суму вже входять комісії платіжного провайдера й мережі. Якщо біржа знімає комісію за виведення з суми, надішліть стільки, щоб дійшло не менше вказаного; недостачу можна доплатити на ту саму адресу.',
    waiting: 'Чекаємо на переказ… сторінка оновлюється сама.',
    validFor: (time: string): string => `Сума й адреса дійсні ще ${time}.`,
    expired:
      'Час на оплату минув. Якщо ви вже надіслали гроші, нічого не робіть: платіж зарахується, щойно мережа його підтвердить. Якщо ні, оберіть мережу ще раз, і ми покажемо актуальну суму.',
    partial: (received: string, amount: string, token: string): string =>
      `Отримано ${received} з ${amount} ${token}.`,
    sendRest: 'Надішліть ще',
    sameAddress: 'на ту саму адресу',
    supportBefore: 'Якщо ви надіслали повну суму, а бачите це повідомлення, напишіть',
    supportLink: 'у підтримку в Discord',
    supportAfter: (orderId: string): string => `і вкажіть номер замовлення: ${orderId}.`,
    devPay: 'Локально (фейковий провайдер) оплату імітує команда:',
    refresh: 'Оновити стан',
    paid: 'оплачено',
    yourKey: 'Ваш ключ:',
    toLicenses: 'До моїх ліцензій →',
    failed: 'оплата не пройшла',
    retry: 'спробувати ще раз',
  },
  notFound: { title: 'Сторінку не знайдено', home: 'На головну' },
  guides: {
    title: 'Гайди',
    list: 'Усі гайди',
    videoSoon: 'Відео з’явиться тут',
    notFound: 'Такого гайду немає.',
  },
  account: {
    title: 'Кабінет',
    configsTitle: 'Мої конфіги',
    configsLead:
      'Завантажте .json конфіга з програми, дайте йому назву — і він буде доступний на будь-якому вашому пристрої.',
    file: 'Файл .json',
    name: 'Назва',
    namePlaceholder: 'наприклад, main-profile',
    nameHint: 'Латиниця, цифри, «-» і «_», до 64 символів.',
    upload: 'Зберегти конфіг',
    uploading: 'Зберігаємо…',
    saved: (name: string): string => `Конфіг «${name}» збережено.`,
    badJson: 'Це не JSON: перевірте файл.',
    noConfigs: 'Конфігів ще немає.',
    updated: 'оновлено',
    download: 'Завантажити',
    remove: 'Видалити',
    example: 'Приклад конфіга',
    testCode: 'Тестовий код для входу на localhost: 1111-1111',
  },
  errors: {
    offline: 'Немає зв’язку із сервером. Спробуйте ще раз.',
    INVALID_CODE: 'Код неправильний або застарів. Перевірте лист або надішліть новий код.',
    TOO_MANY_REQUESTS: 'Забагато запитів коду. Зачекайте трохи й спробуйте знову.',
    VALIDATION_ERROR: 'Перевірте email і код: код складається із 6 цифр.',
    FORBIDDEN: 'Запит відхилено. Оновіть сторінку й спробуйте ще раз.',
    UNAUTHENTICATED: 'Сесія завершилась — увійдіть знову.',
    DB_UNAVAILABLE: 'Сервіс тимчасово недоступний. Спробуйте за хвилину.',
    NOT_FOUND: 'Не знайдено.',
    PLAN_NOT_AVAILABLE: 'Цей тариф зараз не продається. Оновіть сторінку й оберіть інший.',
    PAYMENT_METHOD_UNAVAILABLE: 'Ця мережа зараз не приймається. Оберіть іншу.',
    PAYMENTS_UNAVAILABLE: 'Платіжний провайдер не відповідає. Спробуйте за хвилину.',
    MAIL_UNAVAILABLE: 'Не вдалося надіслати лист. Спробуйте за хвилину.',
    ORDER_NOT_PAYABLE: 'Замовлення вже закрите. Оновіть сторінку.',
    ORDER_PARTLY_PAID:
      'На це замовлення вже надійшла частина оплати в іншій мережі. Доплатіть туди ж.',
  } as Record<string, string>,
};

export type Messages = typeof uk;

const en: Messages = {
  locale: 'en-US',
  nav: {
    guides: 'Guides',
    plans: 'Plans',
    licenses: 'My licenses',
    account: 'Account',
    signIn: 'Sign in',
    signOut: 'Sign out',
    admin: 'Admin',
  },
  support: 'Support',
  supportNote: 'Questions, bugs, ideas — talk to us on Discord.',
  langLabel: 'Language',
  hero: {
    title: 'Neural Zeta · AI CV tracking engine',
    lead: 'Buy a key, launch the app — it just works on your device. No passwords: sign in with a code from your email.',
    cta: 'Choose a plan',
    scroll: 'Scroll',
  },
  showcase: {
    soon: 'A video of the app in action — coming soon',
  },
  menu: {
    title: 'Interactive menu',
    soon: 'The interactive menu will be here — coming soon',
  },
  plans: {
    title: 'Plans',
    lead: 'A license binds to your device (HWID) on first launch. The term starts at activation, not at purchase.',
    trialBefore: 'Want to try it first?',
    trialLink: 'Open a ticket on our Discord',
    trialAfter: 'and get a free 1-day Ready Engine key.',
    names: {
      'engine-monthly': 'Engine · month',
      'engine-quarterly': 'Engine · quarter',
      'ready-monthly': 'Ready Engine · month',
      'ready-quarterly': 'Ready Engine · quarter',
      monthly: 'Monthly',
      quarterly: 'Quarterly',
      yearly: 'Yearly',
    },
    tiers: { ENGINE: 'Engine', READY_ENGINE: 'Ready Engine' },
    period: 'Term',
    month: 'Month',
    quarter: 'Quarter',
    perMonth: (price) => `≈ ${price} per month`,
    save: (pct) => `save ${pct} %`,
    days: (n) => `${n} days after activation`,
    lifetime: 'Lifetime',
    soon: 'Coming soon',
    lifetimeNote: 'One payment, no renewals. Terms are being prepared.',
    buy: 'Buy',
    buying: 'Creating the order…',
    readyIncludes:
      'With Ready Engine you get all our ready custom models and the ability to upload your own.',
    allModels: 'All ready models are included; the loader downloads them itself:',
    modelSoon: 'coming soon',
    engineOnly:
      "You are buying Engine only, without any ready custom models: you'll have to bring your own.",
    toPayment: 'Continue to payment',
    back: 'Back',
  },
  admin: {
    title: 'Admin',
    onlyAdmin: 'This page is for the administrator only.',
    tabs: {
      orders: 'Orders',
      licenses: 'Keys',
      issue: 'Issue a key',
      refunds: 'To refund',
    },
    search: 'Search',
    searchOrders: "Key or buyer's email",
    ownerEmail: "Buyer's email",
    anyStatus: 'any status',
    empty: 'Nothing found.',
    colCreated: 'Created',
    colBuyer: 'Buyer',
    colPlan: 'Plan',
    colAmount: 'Amount',
    colStatus: 'Status',
    colKey: 'Key',
    colReceived: 'Received',
    colOwner: 'Owner',
    colProduct: 'Product',
    colDevice: 'Device (HWID)',
    colValid: 'Valid until',
    colActions: 'Actions',
    colRefunded: 'refunded',
    orderStatus: {
      PENDING: 'awaiting payment',
      PAID: 'paid',
      FAILED: 'failed',
    },
    open: 'Open',
    close: 'Close',
    orderTitle: 'Order',
    paidAt: 'paid',
    license: 'License',
    noLicense: 'No license yet: the order is not paid.',
    invoices: 'Invoices and transactions',
    noInvoices: 'No invoices.',
    card: 'Card',
    remaining: 'left',
    invoiceStatus: {
      PAID: 'paid the order',
      EXTRA: 'to refund',
      AWAITING: 'awaiting',
      PARTIAL: 'partly paid',
      EXPIRED: 'expired',
    },
    ban: 'Ban',
    resetHwid: 'Reset HWID',
    confirmBan: (key) => `Ban the key ${key}? The loader will stop accepting it.`,
    confirmReset: (key) =>
      `Reset the device of ${key}? It can then be activated on another device; the term stays.`,
    issueOwner: 'To whom',
    noOwner: 'No owner',
    noOwnerNote: 'you hand the keys over; several at once',
    keysCount: (n) => `keys: ${n}`,
    chooseOwnerFirst: 'Choose who gets the key first.',
    days: 'Days from activation',
    issue: 'Issue the key',
    issueMany: (n) => `Issue ${n} keys`,
    issued: 'Issued key',
    issuedMany: (n) => `Issued ${n} keys`,
    count: 'How many keys (up to 100)',
    download: 'Download .txt',
    refundsNote:
      'Money that arrived on a closed order or above the invoice amount. Once you have sent it back from your wallet, mark it here.',
    minExtra: 'From amount, USDT',
    nothingToRefund: 'Nothing to refund.',
    toRefund: 'to refund',
    overpaid: 'overpaid',
    wholeAmount: 'all of it (an extra invoice)',
    openOrder: 'open the order',
    txFrom: 'Transactions (the sender is in the block explorer):',
    markRefunded: 'Mark refunded',
    refundAmount: (extra) => `Amount (empty = ${extra})`,
    refundNote: 'Note, e.g. the refund txid',
    save: 'Save',
  },
  loading: 'Loading…',
  login: {
    title: 'Sign in',
    email: 'Email',
    code: 'Code from the email',
    sent: (email) =>
      `We sent an email with a code and a sign-in link to ${email}. The code is valid for 10 minutes.`,
    send: 'Send code',
    submit: 'Sign in',
    wait: 'Please wait…',
    resendIn: (s) => `Send the code again in ${s} s`,
    resend: 'Send the code again',
    otherEmail: 'Use another email',
    noPassword: 'No password needed. If you have no account yet, we will create one.',
    checkingLink: 'Checking the link…',
    noToken: 'The link has no sign-in code. Open the link from the email again.',
    newCode: 'Get a new code',
  },
  download: 'Download the loader',
  licenses: {
    title: 'My licenses',
    downloadHint:
      'Run NeuralZeta_Loader.exe and enter the key: it installs and starts the program.',
    empty: 'No licenses yet —',
    choosePlan: 'choose a plan',
    key: 'Key',
    tier: 'Plan',
    state: 'Status',
    device: 'Device (HWID)',
    activated: 'Activated',
    validUntil: 'Valid until',
    afterActivation: (n) => `${n} days from activation`,
    status: {
      UNACTIVATED: 'not activated',
      ACTIVE: 'active',
      EXPIRED: 'expired',
      BANNED: 'banned',
    },
  },
  order: {
    title: 'Order',
    summary: 'Plan',
    created: 'created',
    pending: 'awaiting payment',
    payByCard: 'Pay by card',
    cardNote: 'Visa, Mastercard, Apple Pay, Google Pay and more.',
    cardRegions:
      'Cards are not accepted everywhere: services marked USA or EU/EEA work only for accounts from there. From Ukraine, Kazakhstan and most CIS countries a card will most likely not work right now: pay with crypto (USDT or USDC), which you can buy e.g. on Binance P2P.',
    cardAny: 'Visa / Mastercard',
    cardTitle: 'Card payment',
    cardChoose:
      "Choose a payment service. Each has its own fee, already in the price. The service's page opens.",
    cardNone: 'No payment service takes this amount right now. Pay with crypto or try again later.',
    cardStarted: (amount) =>
      `Card payment started: $${amount}. If you have paid, your key will appear here once the provider confirms the payment (usually a few minutes).`,
    cardAgain: 'Choose a service again',
    cardPartial: (received, amount) =>
      `The provider sent ${received} of $${amount}: not enough to issue the key.`,
    orCrypto: 'or pay with crypto',
    payHelp: 'Trouble paying? We will help',
    noCrypto: 'No crypto? Step by step: how to buy USDT and pay',
    payHelpLink: 'on Discord',
    pendingNote:
      'Choose a network and a coin (USDT or USDC): we will show the address and the exact amount. Your key will appear here.',
    payWith: 'Network and coin',
    paymentsOff:
      'Payments are temporarily unavailable. Your order is saved: come back a bit later.',
    networkNames: {
      trc20_usdt: 'TRON (TRC-20)',
      bep20_usdt: 'BNB Chain (BEP-20)',
      bep20_usdc: 'BNB Chain (BEP-20)',
      polygon_usdt: 'Polygon',
      polygon_usdc: 'Polygon',
      sol_usdt: 'Solana',
      sol_usdc: 'Solana',
      ton_usdt: 'TON',
    },
    higherFee: 'higher fee',
    tronNote:
      'On TRON the network fee is higher than elsewhere (it is already in the amount), and the provider does not forward less than 10 USDT at a time. Send the whole amount in one transfer.',
    tronTopUp:
      'On TRON the provider does not forward less than 10 USDT at a time. If the top-up is smaller, write to support with your order number and we will help.',
    send: 'Send exactly',
    to: 'to the address',
    copy: 'Copy',
    copied: 'Copied',
    onlyNetwork: (network, token) =>
      `${token} on ${network} only. Another coin or network will not arrive, even if the address looks valid.`,
    feesNote:
      'The amount already includes the payment provider and network fees. If your exchange takes its withdrawal fee out of the amount, send enough for at least this much to arrive; you can top up a shortfall to the same address.',
    waiting: 'Waiting for the transfer… this page refreshes by itself.',
    validFor: (time) => `The amount and address are valid for ${time} more.`,
    expired:
      'Time to pay is over. If you have already sent the money, do nothing: the payment will be credited as soon as the network confirms it. If not, choose the network again and we will show the current amount.',
    partial: (received, amount, token) => `Received ${received} of ${amount} ${token}.`,
    sendRest: 'Send another',
    sameAddress: 'to the same address',
    supportBefore: 'If you sent the full amount and still see this message, contact',
    supportLink: 'support on Discord',
    supportAfter: (orderId) => `with the order number: ${orderId}.`,
    devPay: 'Locally (fake provider) simulate the payment with:',
    refresh: 'Refresh',
    paid: 'paid',
    yourKey: 'Your key:',
    toLicenses: 'To my licenses →',
    failed: 'payment failed',
    retry: 'try again',
  },
  notFound: { title: 'Page not found', home: 'Home' },
  guides: {
    title: 'Guides',
    list: 'All guides',
    videoSoon: 'The video will be here',
    notFound: 'There is no such guide.',
  },
  account: {
    title: 'Account',
    configsTitle: 'My configs',
    configsLead:
      'Upload a .json config from the app and name it — it will be available on any of your devices.',
    file: '.json file',
    name: 'Name',
    namePlaceholder: 'e.g. main-profile',
    nameHint: 'Latin letters, digits, “-” and “_”, up to 64 characters.',
    upload: 'Save config',
    uploading: 'Saving…',
    saved: (name) => `Config “${name}” saved.`,
    badJson: 'This is not JSON: check the file.',
    noConfigs: 'No configs yet.',
    updated: 'updated',
    download: 'Download',
    remove: 'Delete',
    example: 'Example config',
    testCode: 'Test sign-in code on localhost: 1111-1111',
  },
  errors: {
    offline: 'No connection to the server. Please try again.',
    INVALID_CODE: 'The code is wrong or expired. Check the email or request a new code.',
    TOO_MANY_REQUESTS: 'Too many code requests. Wait a little and try again.',
    VALIDATION_ERROR: 'Check the email and the code: the code has 6 digits.',
    FORBIDDEN: 'The request was rejected. Reload the page and try again.',
    UNAUTHENTICATED: 'Your session has ended — please sign in again.',
    DB_UNAVAILABLE: 'The service is temporarily unavailable. Try again in a minute.',
    NOT_FOUND: 'Not found.',
    PLAN_NOT_AVAILABLE:
      'This plan is not on sale right now. Reload the page and choose another one.',
    PAYMENT_METHOD_UNAVAILABLE: 'This network is not accepted right now. Choose another one.',
    PAYMENTS_UNAVAILABLE: 'The payment provider does not answer. Try again in a minute.',
    MAIL_UNAVAILABLE: 'The letter could not be sent. Try again in a minute.',
    ORDER_NOT_PAYABLE: 'The order is already closed. Reload the page.',
    ORDER_PARTLY_PAID:
      'Part of this order is already paid on another network. Send the rest there.',
  },
};

const ru: Messages = {
  locale: 'ru-RU',
  nav: {
    guides: 'Гайды',
    plans: 'Тарифы',
    licenses: 'Мои лицензии',
    account: 'Кабинет',
    signIn: 'Войти',
    signOut: 'Выйти',
    admin: 'Админка',
  },
  support: 'Поддержка',
  supportNote: 'Вопросы, баги, идеи — пишите нам в Discord.',
  langLabel: 'Язык',
  hero: {
    title: 'Neural Zeta · AI CV tracking engine',
    lead: 'Покупаете ключ, запускаете программу — и она работает на вашем устройстве. Без паролей: вход кодом из почты.',
    cta: 'Выбрать тариф',
    scroll: 'Листайте',
  },
  showcase: {
    soon: 'Видео с работой программы — скоро',
  },
  menu: {
    title: 'Интерактивное меню',
    soon: 'Здесь появится интерактивное меню — скоро',
  },
  plans: {
    title: 'Тарифы',
    lead: 'Лицензия привязывается к устройству (HWID) при первом запуске. Срок идёт от активации, а не от покупки.',
    trialBefore: 'Хотите сначала попробовать?',
    trialLink: 'Откройте тикет в нашем Discord',
    trialAfter: '— и получите бесплатный ключ Ready Engine на 1 день.',
    names: {
      'engine-monthly': 'Engine · месяц',
      'engine-quarterly': 'Engine · квартал',
      'ready-monthly': 'Ready Engine · месяц',
      'ready-quarterly': 'Ready Engine · квартал',
      monthly: 'Месяц',
      quarterly: 'Квартал',
      yearly: 'Год',
    },
    tiers: { ENGINE: 'Engine', READY_ENGINE: 'Ready Engine' },
    period: 'Срок',
    month: 'Месяц',
    quarter: 'Квартал',
    perMonth: (price) => `≈ ${price} в месяц`,
    save: (pct) => `выгода ${pct} %`,
    days: (n) => `${n} дней после активации`,
    lifetime: 'Навсегда',
    soon: 'Скоро',
    lifetimeNote: 'Одна оплата без продлений. Готовим условия.',
    buy: 'Купить',
    buying: 'Создаём заказ…',
    readyIncludes:
      'С Ready Engine вы получаете все наши готовые кастомные модели и возможность загружать свои.',
    allModels: 'Входят все готовые модели, лоадер скачает их сам:',
    modelSoon: 'скоро',
    engineOnly:
      'Вы покупаете только Engine, без готовых кастомных моделей: свои модели придётся принести самостоятельно.',
    toPayment: 'Перейти к оплате',
    back: 'Назад',
  },
  admin: {
    title: 'Админка',
    onlyAdmin: 'Эта страница только для администратора.',
    tabs: {
      orders: 'Заказы',
      licenses: 'Ключи',
      issue: 'Выдать ключ',
      refunds: 'К возврату',
    },
    search: 'Найти',
    searchOrders: 'Ключ или почта покупателя',
    ownerEmail: 'Почта покупателя',
    anyStatus: 'любое состояние',
    empty: 'Ничего не найдено.',
    colCreated: 'Создано',
    colBuyer: 'Покупатель',
    colPlan: 'Тариф',
    colAmount: 'Сумма',
    colStatus: 'Состояние',
    colKey: 'Ключ',
    colReceived: 'Поступило',
    colOwner: 'Владелец',
    colProduct: 'Продукт',
    colDevice: 'Устройство (HWID)',
    colValid: 'Действует до',
    colActions: 'Действия',
    colRefunded: 'возвращено',
    orderStatus: {
      PENDING: 'ждёт оплаты',
      PAID: 'оплачено',
      FAILED: 'не удалось',
    },
    open: 'Открыть',
    close: 'Закрыть',
    orderTitle: 'Заказ',
    paidAt: 'оплачено',
    license: 'Лицензия',
    noLicense: 'Лицензии ещё нет: заказ не оплачен.',
    invoices: 'Счета и транзакции',
    noInvoices: 'Счетов нет.',
    card: 'Карта',
    remaining: 'осталось',
    invoiceStatus: {
      PAID: 'оплатил заказ',
      EXTRA: 'к возврату',
      AWAITING: 'ждёт',
      PARTIAL: 'частично',
      EXPIRED: 'просрочен',
    },
    ban: 'Заблокировать',
    resetHwid: 'Сбросить HWID',
    confirmBan: (key) => `Заблокировать ключ ${key}? Лоадер перестанет его принимать.`,
    confirmReset: (key) =>
      `Сбросить привязку ключа ${key}? Его можно будет активировать на другом устройстве, срок не изменится.`,
    issueOwner: 'Кому',
    noOwner: 'Без владельца',
    noOwnerNote: 'ключи передадите сами; можно несколько сразу',
    keysCount: (n) => `ключей: ${n}`,
    chooseOwnerFirst: 'Сначала выберите, кому выдать ключ.',
    days: 'Дней от активации',
    issue: 'Выдать ключ',
    issueMany: (n) => `Выдать ключей: ${n}`,
    issued: 'Выдан ключ',
    issuedMany: (n) => `Выдано ключей: ${n}`,
    count: 'Сколько ключей (до 100)',
    download: 'Скачать .txt',
    refundsNote:
      'Деньги, пришедшие на закрытый заказ или сверх суммы счёта. Вернули их со своего кошелька — отметьте здесь.',
    minExtra: 'От суммы, USDT',
    nothingToRefund: 'Возвращать нечего.',
    toRefund: 'вернуть',
    overpaid: 'переплата',
    wholeAmount: 'всё полученное (лишний счёт)',
    openOrder: 'открыть заказ',
    txFrom: 'Транзакции (отправителя видно в блок-эксплорере):',
    markRefunded: 'Отметить возврат',
    refundAmount: (extra) => `Сумма (пусто = ${extra})`,
    refundNote: 'Заметка, напр. txid возврата',
    save: 'Сохранить',
  },
  loading: 'Загрузка…',
  login: {
    title: 'Вход',
    email: 'Email',
    code: 'Код из письма',
    sent: (email) =>
      `Мы отправили на ${email} письмо с кодом и ссылкой для входа. Код действует 10 минут.`,
    send: 'Отправить код',
    submit: 'Войти',
    wait: 'Подождите…',
    resendIn: (s) => `Отправить код ещё раз через ${s} с`,
    resend: 'Отправить код ещё раз',
    otherEmail: 'Другой email',
    noPassword: 'Пароль не нужен. Если аккаунта ещё нет, мы его создадим.',
    checkingLink: 'Проверяем ссылку…',
    noToken: 'В ссылке нет кода входа. Откройте ссылку из письма ещё раз.',
    newCode: 'Получить новый код',
  },
  download: 'Скачать лоадер',
  licenses: {
    title: 'Мои лицензии',
    downloadHint:
      'Запустите NeuralZeta_Loader.exe и введите ключ: он установит и запустит программу.',
    empty: 'Лицензий ещё нет —',
    choosePlan: 'выберите тариф',
    key: 'Ключ',
    tier: 'Тариф',
    state: 'Состояние',
    device: 'Устройство (HWID)',
    activated: 'Активирована',
    validUntil: 'Действует до',
    afterActivation: (n) => `${n} дн. от активации`,
    status: {
      UNACTIVATED: 'не активирована',
      ACTIVE: 'активна',
      EXPIRED: 'просрочена',
      BANNED: 'заблокирована',
    },
  },
  order: {
    title: 'Заказ',
    summary: 'Тариф',
    created: 'создан',
    pending: 'ждёт оплаты',
    payByCard: 'Оплатить картой',
    cardNote: 'Visa, Mastercard, Apple Pay, Google Pay и другие.',
    cardRegions:
      'Карты принимают не во всех странах: сервисы с пометкой USA или EU/EEA — только для аккаунтов оттуда. Из России, Украины, Казахстана и большинства стран СНГ картой сейчас, скорее всего, не получится: оплатите криптой (USDT или USDC), купить её можно, например, на Binance P2P.',
    cardAny: 'Visa / Mastercard',
    cardTitle: 'Оплата картой',
    cardChoose:
      'Выберите платёжный сервис. У каждого своя комиссия, она уже входит в цену. Откроется страница сервиса.',
    cardNone:
      'Сейчас ни один платёжный сервис не принимает эту сумму. Оплатите криптой или попробуйте позже.',
    cardStarted: (amount) =>
      `Оплата картой начата: $${amount}. Если уже заплатили, ключ появится здесь, как только провайдер подтвердит оплату (обычно несколько минут).`,
    cardAgain: 'Выбрать сервис ещё раз',
    cardPartial: (received, amount) =>
      `От провайдера поступило ${received} из $${amount}: этого мало, чтобы выдать ключ.`,
    orCrypto: 'или криптой',
    payHelp: 'Не получается оплатить? Поможем',
    noCrypto: 'Нет крипты? Пошаговая инструкция: как купить USDT и оплатить',
    payHelpLink: 'в Discord',
    pendingNote:
      'Выберите сеть и монету (USDT или USDC): покажем адрес и точную сумму. Ключ появится здесь сам.',
    payWith: 'Сеть и монета',
    paymentsOff: 'Оплата временно недоступна. Заказ сохранён: вернитесь сюда чуть позже.',
    networkNames: {
      trc20_usdt: 'TRON (TRC-20)',
      bep20_usdt: 'BNB Chain (BEP-20)',
      bep20_usdc: 'BNB Chain (BEP-20)',
      polygon_usdt: 'Polygon',
      polygon_usdc: 'Polygon',
      sol_usdt: 'Solana',
      sol_usdc: 'Solana',
      ton_usdt: 'TON',
    },
    higherFee: 'выше комиссия',
    tronNote:
      'В TRON комиссия сети выше, чем в других (она уже в сумме), а меньше 10 USDT за раз провайдер не пересылает. Отправьте всю сумму одним переводом.',
    tronTopUp:
      'В TRON меньше 10 USDT за раз провайдер не пересылает. Если доплата меньше, напишите в поддержку с номером заказа — поможем.',
    send: 'Отправьте ровно',
    to: 'на адрес',
    copy: 'Копировать',
    copied: 'Скопировано',
    onlyNetwork: (network, token) =>
      `Только ${token} в сети ${network}. Другая монета или другая сеть не дойдут, даже если адрес подходит.`,
    feesNote:
      'В сумму уже входят комиссии платёжного провайдера и сети. Если биржа снимает комиссию за вывод из суммы, отправьте столько, чтобы дошло не меньше указанного; недостачу можно доплатить на тот же адрес.',
    waiting: 'Ждём перевод… страница обновляется сама.',
    validFor: (time) => `Сумма и адрес действительны ещё ${time}.`,
    expired:
      'Время на оплату истекло. Если вы уже отправили деньги, ничего не делайте: платёж зачтётся, как только сеть его подтвердит. Если нет, выберите сеть ещё раз, и мы покажем актуальную сумму.',
    partial: (received, amount, token) => `Получено ${received} из ${amount} ${token}.`,
    sendRest: 'Отправьте ещё',
    sameAddress: 'на тот же адрес',
    supportBefore: 'Если вы отправили полную сумму, а видите это сообщение, напишите',
    supportLink: 'в поддержку в Discord',
    supportAfter: (orderId) => `и укажите номер заказа: ${orderId}.`,
    devPay: 'Локально (фейковый провайдер) оплату имитирует команда:',
    refresh: 'Обновить состояние',
    paid: 'оплачено',
    yourKey: 'Ваш ключ:',
    toLicenses: 'К моим лицензиям →',
    failed: 'оплата не прошла',
    retry: 'попробовать ещё раз',
  },
  notFound: { title: 'Страница не найдена', home: 'На главную' },
  guides: {
    title: 'Гайды',
    list: 'Все гайды',
    videoSoon: 'Видео появится здесь',
    notFound: 'Такого гайда нет.',
  },
  account: {
    title: 'Кабинет',
    configsTitle: 'Мои конфиги',
    configsLead:
      'Загрузите .json конфига из программы, дайте ему название — и он будет доступен на любом вашем устройстве.',
    file: 'Файл .json',
    name: 'Название',
    namePlaceholder: 'например, main-profile',
    nameHint: 'Латиница, цифры, «-» и «_», до 64 символов.',
    upload: 'Сохранить конфиг',
    uploading: 'Сохраняем…',
    saved: (name) => `Конфиг «${name}» сохранён.`,
    badJson: 'Это не JSON: проверьте файл.',
    noConfigs: 'Конфигов ещё нет.',
    updated: 'обновлён',
    download: 'Скачать',
    remove: 'Удалить',
    example: 'Пример конфига',
    testCode: 'Тестовый код для входа на localhost: 1111-1111',
  },
  errors: {
    offline: 'Нет связи с сервером. Попробуйте ещё раз.',
    INVALID_CODE: 'Код неверный или устарел. Проверьте письмо или отправьте новый код.',
    TOO_MANY_REQUESTS: 'Слишком много запросов кода. Подождите немного и попробуйте снова.',
    VALIDATION_ERROR: 'Проверьте email и код: код состоит из 6 цифр.',
    FORBIDDEN: 'Запрос отклонён. Обновите страницу и попробуйте ещё раз.',
    UNAUTHENTICATED: 'Сессия завершилась — войдите снова.',
    DB_UNAVAILABLE: 'Сервис временно недоступен. Попробуйте через минуту.',
    NOT_FOUND: 'Не найдено.',
    PLAN_NOT_AVAILABLE: 'Этот тариф сейчас не продаётся. Обновите страницу и выберите другой.',
    PAYMENT_METHOD_UNAVAILABLE: 'Эта сеть сейчас не принимается. Выберите другую.',
    PAYMENTS_UNAVAILABLE: 'Платёжный провайдер не отвечает. Попробуйте через минуту.',
    MAIL_UNAVAILABLE: 'Не удалось отправить письмо. Попробуйте через минуту.',
    ORDER_NOT_PAYABLE: 'Заказ уже закрыт. Обновите страницу.',
    ORDER_PARTLY_PAID: 'На этот заказ уже пришла часть оплаты в другой сети. Доплатите туда же.',
  },
};

const MESSAGES: Record<Lang, Messages> = { uk, ru, en };
const STORAGE_KEY = 'nzeta.lang';

function isLang(value: string | null): value is Lang {
  return value !== null && (LANGS as readonly string[]).includes(value);
}

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLang(saved)) return saved;
  } catch {
    // storage blocked: fall through to the browser language
  }
  const browser = navigator.language.toLowerCase();
  if (browser.startsWith('uk')) return 'uk';
  // A Russian browser gets Russian, so nobody needs the browser page translator
  // (it rewrites the DOM under React: translator-guard.ts).
  if (browser.startsWith('ru')) return 'ru';
  return 'en';
}

interface I18nState {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: Messages;
  formatPrice: (cents: number) => string;
  formatDate: (iso: string | null) => string;
}

const I18nContext = createContext<I18nState | null>(null);

export function I18nProvider({ children }: { children: ReactNode }): ReactElement {
  const [lang, setLangState] = useState<Lang>(initialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next: Lang): void => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // the choice lives only for this tab
    }
  }, []);

  const value = useMemo<I18nState>(() => {
    const t = MESSAGES[lang];
    const money = new Intl.NumberFormat(t.locale, { style: 'currency', currency: 'USD' });
    return {
      lang,
      setLang,
      t,
      formatPrice: (cents): string => money.format(cents / 100),
      formatDate: (iso): string =>
        iso === null ? '—' : new Date(iso).toLocaleDateString(t.locale),
    };
  }, [lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nState {
  const ctx = useContext(I18nContext);
  if (ctx === null) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}
