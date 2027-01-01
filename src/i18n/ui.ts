import type { Language } from '@/i18n/config'
import { ariaLabels } from './aria.mjs'

export interface AriaLabels {
  ariaSiteChrome: string
  ariaSiteNavigation: string
  ariaSkipToContent: string
  ariaSwitchLanguage: string
  ariaToggleTheme: string
  ariaGoBack: string
  ariaBackToTop: string
  ariaClose: string
  ariaImageViewer: string
  ariaZoomImage: string
  ariaZoomImageWithAlt: string
  ariaYearNavigation: string
  ariaPagination: string
  ariaPreviousPage: string
  ariaNextPage: string
  ariaJumpToPage: string
  ariaEnterPageNumber: string
  ariaCopyCode: string
  ariaLinkToHeading: string
  ariaScrollableTable: string
  ariaScrollableEquation: string
  ariaFootnotesHeading: string
  ariaFootnoteBackref: string
}

export interface Translation extends AriaLabels {
  title: string
  subtitle: string
  description: string
  posts: string
  notes?: string
  notesIntro?: string
  notesEmpty?: string
  journals?: string
  journalsIntro?: string
  journalsEmpty?: string
  tags: string
  about: string
  search: string
  searchPlaceholder: string
  searchLoading: string
  searchError: string
  searchNoResults: string
  searchResultsFound: string
  toc: string
  notFoundTitle: string
  notFoundDescription: string
  tech?: string
  life?: string
  science?: string
  categories?: string
  categoriesInTotal?: string
  postsInTotal?: string
  tagsInTotal?: string
  allTags?: string
  timeline?: string
  entriesInTotal?: string
  copyCode?: string
  codeCopied?: string
  codeCopyFailed?: string
  previousPage?: string
  nextPage?: string
  paginationJumpPlaceholder?: string
  footerPoweredBy?: string
  updatedDatePrefix?: string
  readingTime?: string
  timelineDescription?: string
  tagsDescription?: string
  categoriesDescription?: string
  tagTitle?: string
  tagDescription?: string
  categoryDescription?: string
  askAiTitle?: string
  askAiIntro?: string
  askAiPlaceholder?: string
  askAiPlaceholderLimited?: string
  askAiLoading?: string
  askAiProvenance?: string
  askAiRateLimitTitle?: string
  askAiRateLimitBody?: string
  askAiErrorTitle?: string
  askAiErrorBody?: string
  askAiOpenSearch?: string
  askAiRetry?: string
  askAiReset?: string
  askAiSend?: string
  askAiInputLabel?: string
  askAiCiteLabel?: string
  askAiStarters?: string[]
}

export const ui: Record<Language, Translation> = {
  'de': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'Die Schönheit der Typografie wiederbeleben',
    description: 'Shiori ist ein statisches Blog-Theme basierend auf dem Astro-Framework. Inspiriert von traditioneller Buchtypografie schafft es ein ruhiges, lesefreundliches Erlebnis für mehrsprachige persönliche Blogs.',
    posts: 'Beiträge',
    tags: 'Schlagwörter',
    allTags: 'Alle Schlagwörter',
    about: 'Über',
    search: 'Suche',
    searchPlaceholder: 'Suchbegriff eingeben...',
    searchLoading: 'Suche wird geladen…',
    searchError: 'Die Suche ist derzeit nicht verfügbar. Bitte versuche es später erneut.',
    searchNoResults: 'Keine Ergebnisse gefunden',
    searchResultsFound: 'Ergebnisse gefunden',
    toc: 'Inhaltsverzeichnis',
    notFoundTitle: 'Seite nicht gefunden',
    notFoundDescription: 'Die gesuchte Seite existiert nicht oder wurde verschoben.',
  },
  'en': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'A quiet, typography-first personal blog',
    description: 'A quiet, typography-first multilingual blog built with Astro and Shiori.',
    posts: 'Posts',
    notes: 'Notes',
    notesIntro: 'Personal study notes (often rough, incomplete, and subject to change).',
    notesEmpty: 'No notes yet.',
    journals: 'Journal',
    journalsIntro: 'Personal journal entries (diary-like and unpolished).',
    journalsEmpty: 'No journal entries yet.',
    tags: 'Tags',
    about: 'About',
    search: 'Search',
    searchPlaceholder: 'Type to search...',
    searchLoading: 'Loading search…',
    searchError: 'Search is unavailable right now. Please try again later.',
    searchNoResults: 'No results found',
    searchResultsFound: 'results found',
    toc: 'Table of Contents',
    notFoundTitle: 'Page Not Found',
    notFoundDescription: 'It looks like the page you\'re looking for does not exist or has been moved.',
    tech: 'Tech',
    life: 'Life',
    science: 'Science',
    categories: 'Categories',
    categoriesInTotal: 'categories in total',
    postsInTotal: 'posts in total',
    tagsInTotal: 'tags in total',
    allTags: 'All tags',
    timeline: 'Timeline',
    entriesInTotal: 'entries in total',
    copyCode: 'Copy code',
    codeCopied: 'Code copied to clipboard',
    codeCopyFailed: 'Failed to copy code',
    previousPage: 'Previous',
    nextPage: 'Next',
    paginationJumpPlaceholder: 'Go',
    footerPoweredBy: 'Powered by {astro} and {shiori}',
    updatedDatePrefix: 'updated',
    readingTime: '{minutes} min',
    timelineDescription: 'Browse all posts, study notes, and journal entries chronologically by year.',
    tagsDescription: 'Browse all blog posts and notes organized by topic tags.',
    categoriesDescription: 'Browse blog posts grouped by system and custom categories.',
    tagTitle: 'Tag: {tag}',
    tagDescription: 'Browse all posts and notes tagged with "{tag}".',
    categoryDescription: 'Browse all posts in the "{category}" category.',
    askAiTitle: 'Ask Blog',
    askAiIntro: 'Answers strictly from published posts on this blog. Pick a starter question:',
    askAiPlaceholder: 'Ask a question about this blog…',
    askAiPlaceholderLimited: 'Ask AI is temporarily limited. Try Search instead.',
    askAiLoading: 'Reading blog posts…',
    askAiProvenance: 'Based only on articles from this blog',
    askAiRateLimitTitle: 'AI question limit reached',
    askAiRateLimitBody: 'Please try again later, or use site search to find articles directly.',
    askAiErrorTitle: 'Unable to get an answer right now',
    askAiErrorBody: 'The request timed out or failed. You can still search articles directly.',
    askAiOpenSearch: 'Open site search',
    askAiRetry: 'Try again',
    askAiReset: 'New question',
    askAiSend: 'Send',
    askAiInputLabel: 'Ask a question',
    askAiCiteLabel: 'View source {index}',
    askAiStarters: [
      'Summarize the main ideas of this page',
      'What topics does this blog cover?',
      'Recommend a few posts to read first',
    ],
  },
  'es': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'Reviviendo la belleza tipográfica',
    description: 'Shiori es un tema de blog estático basado en el framework Astro, diseñado para ofrecer una experiencia de lectura serena y editorial para blogs personales multilingües.',
    posts: 'Artículos',
    tags: 'Etiquetas',
    allTags: 'Todas las etiquetas',
    about: 'Sobre',
    search: 'Buscar',
    searchPlaceholder: 'Escribe para buscar...',
    searchLoading: 'Cargando búsqueda…',
    searchError: 'La búsqueda no está disponible en este momento. Inténtalo de nuevo más tarde.',
    searchNoResults: 'No se encontraron resultados',
    searchResultsFound: 'resultados encontrados',
    toc: 'Índice',
    notFoundTitle: 'Página no encontrada',
    notFoundDescription: 'La página que buscas no existe o ha sido movida.',
  },
  'fr': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'Raviver la beauté de la typographie',
    description: 'Shiori est un thème de blog statique basé sur le framework Astro, conçu pour offrir une expérience de lecture sobre et éditoriale aux blogs personnels multilingues.',
    posts: 'Articles',
    tags: 'Étiquettes',
    allTags: 'Toutes les étiquettes',
    about: 'À propos',
    search: 'Recherche',
    searchPlaceholder: 'Tapez pour rechercher...',
    searchLoading: 'Chargement de la recherche…',
    searchError: 'La recherche est indisponible pour le moment. Veuillez réessayer plus tard.',
    searchNoResults: 'Aucun résultat trouvé',
    searchResultsFound: 'résultats trouvés',
    toc: 'Table des matières',
    notFoundTitle: 'Page introuvable',
    notFoundDescription: 'La page que vous recherchez n\'existe pas ou a été déplacée.',
  },
  'ja': {
    ...ariaLabels.ja,
    title: 'Shiori',
    subtitle: '静かな読書体験のための個人ブログ',
    description: 'Astro と Shiori で構築された、多言語対応の個人ブログ。',
    posts: '記事',
    notes: 'ノート',
    notesIntro: '学習・問題演習中の個人メモです。未整理・未完成の内容が含まれ、予告なく更新されます。',
    notesEmpty: 'ノートはまだありません。',
    journals: '日記',
    journalsIntro: '日々の記録です（私的な内容を含み、未整理なことがあります）。',
    journalsEmpty: '日記はまだありません。',
    tags: 'タグ',
    about: '概要',
    search: '検索',
    searchPlaceholder: '検索キーワードを入力...',
    searchLoading: '検索を読み込んでいます…',
    searchError: '検索を読み込めませんでした。しばらくしてからもう一度お試しください。',
    searchNoResults: '結果が見つかりません',
    searchResultsFound: '件の結果',
    toc: '目次',
    notFoundTitle: 'ページが見つかりません',
    notFoundDescription: 'お探しのページは存在しないか、移動された可能性があります。',
    tech: '技術',
    life: '生活',
    science: '科学',
    categories: 'カテゴリー',
    categoriesInTotal: '件のカテゴリー',
    postsInTotal: '件の記事',
    tagsInTotal: '個のタグ',
    allTags: 'すべてのタグ',
    timeline: 'タイムライン',
    entriesInTotal: '件のエントリー',
    copyCode: 'コードをコピー',
    codeCopied: 'コードをクリップボードにコピーしました',
    codeCopyFailed: 'コードのコピーに失敗しました',
    previousPage: '前のページ',
    nextPage: '次のページ',
    paginationJumpPlaceholder: '移動',
    footerPoweredBy: '{astro} と {shiori} で構築',
    updatedDatePrefix: '更新',
    readingTime: '{minutes} 分',
    timelineDescription: 'すべての記事、ノート、日記を年別のタイムラインで一覧表示します。',
    tagsDescription: 'トピック別のタグからすべての記事やノートを探索できます。',
    categoriesDescription: '技術・科学・生活などのカテゴリー別に記事を一覧表示します。',
    tagTitle: 'タグ：{tag}',
    tagDescription: 'タグ「{tag}」が付いた記事とノートの一覧。',
    categoryDescription: 'カテゴリー「{category}」に属する記事の一覧。',
    askAiTitle: 'ブログに質問',
    askAiIntro: 'このブログの公開記事だけをもとに回答します。まずは質問を選んでみてください：',
    askAiPlaceholder: 'ブログの内容について質問…',
    askAiPlaceholderLimited: '現在AI質問は利用制限中です。サイト内検索をお試しください。',
    askAiLoading: '記事を確認しています…',
    askAiProvenance: '当ブログの記事のみをもとに回答',
    askAiRateLimitTitle: 'AI質問の利用上限に達しました',
    askAiRateLimitBody: '時間をおいて再度お試しください。今はサイト内検索で記事を探せます。',
    askAiErrorTitle: '現在回答を取得できません',
    askAiErrorBody: 'タイムアウトまたは通信エラーが発生しました。サイト内検索をご利用ください。',
    askAiOpenSearch: 'サイト内検索を開く',
    askAiRetry: '再試行',
    askAiReset: '新しく質問する',
    askAiSend: '送信',
    askAiInputLabel: '質問を入力',
    askAiCiteLabel: '出典 {index} を見る',
    askAiStarters: [
      'このページの要点をまとめて',
      'このブログではどんなテーマを扱っていますか？',
      '最初に読むおすすめの記事は？',
    ],
  },
  'ko': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: '판형의 아름다움을 재현하다',
    description: 'Shiori는 Astro 프레임워크를 기반으로 한 정적 블로그 테마로, 다국어 개인 블로그를 위해 차분한 책과 같은 읽기 경험을 제공합니다.',
    posts: '게시물',
    tags: '태그',
    allTags: '모든 태그',
    about: '소개',
    search: '검색',
    searchPlaceholder: '검색어를 입력하세요...',
    searchLoading: '검색을 불러오는 중…',
    searchError: '지금은 검색을 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    searchNoResults: '결과를 찾을 수 없습니다',
    searchResultsFound: '개의 결과',
    toc: '목차',
    notFoundTitle: '페이지를 찾을 수 없습니다',
    notFoundDescription: '찾으시는 페이지가 존재하지 않거나 이동되었습니다.',
  },
  'pl': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'Ożywiając piękno typografii',
    description: 'Shiori to statyczny motyw bloga oparty na frameworku Astro, stworzony z myślą o spokojnym, książkowym doświadczeniu czytania dla wielojęzycznych blogów osobistych.',
    posts: 'Artykuły',
    tags: 'Tagi',
    allTags: 'Wszystkie tagi',
    about: 'O stronie',
    search: 'Szukaj',
    searchPlaceholder: 'Wpisz, aby wyszukać...',
    searchLoading: 'Ładowanie wyszukiwania…',
    searchError: 'Wyszukiwanie jest chwilowo niedostępne. Spróbuj ponownie później.',
    searchNoResults: 'Nie znaleziono wyników',
    searchResultsFound: 'wyników',
    toc: 'Spis treści',
    notFoundTitle: 'Strona nie znaleziona',
    notFoundDescription: 'Strona, której szukasz, nie istnieje lub została przeniesiona.',
  },
  'pt': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'Reviva a beleza da tipografia',
    description: 'Shiori é um tema de blog estático baseado no framework Astro, pensado para proporcionar uma experiência de leitura editorial e tranquila para blogs pessoais multilíngues.',
    posts: 'Artigos',
    tags: 'Tags',
    allTags: 'Todas as tags',
    about: 'Sobre',
    search: 'Pesquisar',
    searchPlaceholder: 'Digite para pesquisar...',
    searchLoading: 'Carregando busca…',
    searchError: 'A busca está indisponível no momento. Tente novamente mais tarde.',
    searchNoResults: 'Nenhum resultado encontrado',
    searchResultsFound: 'resultados encontrados',
    toc: 'Sumário',
    notFoundTitle: 'Página não encontrada',
    notFoundDescription: 'A página que você procura não existe ou foi movida.',
  },
  'ru': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: 'Возрождая красоту типографики',
    description: 'Shiori — это статическая тема блога на основе фреймворка Astro, созданная для спокойного книжного чтения в многоязычных личных блогах.',
    posts: 'Посты',
    tags: 'Теги',
    allTags: 'Все теги',
    about: 'О себе',
    search: 'Поиск',
    searchPlaceholder: 'Введите для поиска...',
    searchLoading: 'Загрузка поиска…',
    searchError: 'Поиск сейчас недоступен. Попробуйте позже.',
    searchResultsFound: 'результатов',
    searchNoResults: 'Результаты не найдены',
    toc: 'Оглавление',
    notFoundTitle: 'Страница не найдена',
    notFoundDescription: 'Запрашиваемая страница не существует или была перемещена.',
  },
  'zh': {
    ...ariaLabels.zh,
    title: 'Shiori',
    subtitle: '专注排版与长文阅读的个人博客',
    description: '基于 Astro 与 Shiori 构建的多语言个人博客。',
    posts: '文章',
    notes: '笔记',
    notesIntro: '个人学习笔记（粗糙、不完整，可能随时更新）。',
    notesEmpty: '还没有笔记。',
    journals: '日记',
    journalsIntro: '个人日记（未整理的随笔）。',
    journalsEmpty: '还没有日记。',
    tags: '标签',
    about: '关于',
    search: '搜索',
    searchPlaceholder: '输入关键词搜索...',
    searchLoading: '正在加载搜索…',
    searchError: '搜索暂时无法使用，请稍后重试。',
    searchNoResults: '没有找到结果',
    searchResultsFound: '个结果',
    toc: '目录',
    notFoundTitle: '页面未找到',
    notFoundDescription: '您访问的页面不存在或已被移动。',
    tech: '技术',
    life: '生活',
    science: '科研',
    categories: '分类',
    categoriesInTotal: '个分类',
    postsInTotal: '篇文章',
    tagsInTotal: '个标签',
    allTags: '全部标签',
    timeline: '时间线',
    entriesInTotal: '条记录',
    copyCode: '复制代码',
    codeCopied: '代码已复制到剪贴板',
    codeCopyFailed: '复制代码失败',
    previousPage: '上一页',
    nextPage: '下一页',
    paginationJumpPlaceholder: '跳转',
    footerPoweredBy: '由 {astro} 与 {shiori} 驱动',
    updatedDatePrefix: '更新于',
    readingTime: '{minutes} 分钟',
    timelineDescription: '按年份浏览所有文章、笔记与日记的时间线归档。',
    tagsDescription: '按标签浏览博客中的所有技术、科研与生活主题文章。',
    categoriesDescription: '按分类浏览博客中的技术、科研与生活等主题专栏。',
    tagTitle: '标签：{tag}',
    tagDescription: '浏览标签「{tag}」下的全部文章与相关内容。',
    categoryDescription: '浏览「{category}」分类下的全部文章。',
    askAiTitle: '问博客',
    askAiIntro: '只根据本站已发文章回答，可以直接点下面一个问题：',
    askAiPlaceholder: '问一个和博客有关的问题…',
    askAiPlaceholderLimited: 'AI 问答暂时不可用，请使用站内搜索',
    askAiLoading: '正在查阅本站文章…',
    askAiProvenance: '仅依据本站文章回答',
    askAiRateLimitTitle: '今日免费 AI 额度已用完',
    askAiRateLimitBody: '稍后再试，现在可以先用站内搜索直接找原文。',
    askAiErrorTitle: '暂时无法获取回答',
    askAiErrorBody: '请求超时或服务暂不可用，现在可以先用站内搜索直接找原文。',
    askAiOpenSearch: '打开站内搜索',
    askAiRetry: '重试',
    askAiReset: '重新提问',
    askAiSend: '发送',
    askAiInputLabel: '输入问题',
    askAiCiteLabel: '查看来源 {index}',
    askAiStarters: [
      '总结这篇文章的核心观点',
      '这个博客主要写哪些主题？',
      '推荐几篇值得先读的文章',
    ],
  },
  'zh-tw': {
    ...ariaLabels.en,
    title: 'Shiori',
    subtitle: '再現版式之美',
    description: 'Shiori 是一款基於 Astro 框架的靜態部落格主題，以書籍版式為靈感，為多語言個人部落格提供安靜克制的閱讀體驗。',
    posts: '文章',
    tags: '標籤',
    about: '關於',
    search: '搜尋',
    searchPlaceholder: '輸入關鍵字搜尋...',
    searchLoading: '正在載入搜尋…',
    searchError: '搜尋暫時無法使用，請稍後重試。',
    searchNoResults: '沒有找到結果',
    searchResultsFound: '個結果',
    toc: '目錄',
    notFoundTitle: '頁面未找到',
    notFoundDescription: '您訪問的頁面不存在或已被移動。',
    tech: '技術',
    life: '生活',
    science: '科研',
    categories: '分類',
    categoriesInTotal: '個分類',
    postsInTotal: '篇文章',
    tagsInTotal: '個標籤',
    allTags: '全部標籤',
    timeline: '時間線',
    entriesInTotal: '條記錄',
    copyCode: '複製程式碼',
    codeCopied: '程式碼已複製到剪貼簿',
    codeCopyFailed: '複製程式碼失敗',
    timelineDescription: '按年份瀏覽所有文章、筆記與日記的時間線歸檔。',
    tagsDescription: '按標籤瀏覽部落格中的所有技術、科研與生活主題文章。',
    categoriesDescription: '按分類瀏覽部落格中的技術、科研與生活等主題專欄。',
    tagTitle: '標籤：{tag}',
    tagDescription: '瀏覽標籤「{tag}」下的全部文章與相關內容。',
    categoryDescription: '瀏覽「{category}」分類下的全部文章。',
  },
}

export function getUI(lang: string): Translation {
  return ui[lang as Language] ?? ui.en
}
