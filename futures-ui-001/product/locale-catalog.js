(() => {
  'use strict';

  const keys = [
    'language', 'spotMarket', 'marketsSection', 'tradeSection', 'walletSection',
    'buy', 'sell', 'spotSwap', 'verifiedBestRouteTitle', 'availableRouteTitle',
    'marketChart', 'walletAssets', 'walletActivity', 'walletTotal', 'walletAvailable',
    'walletDetail', 'walletStatus', 'walletType', 'walletSent', 'walletReceived',
    'walletTradeFee', 'walletGas', 'walletProviders', 'walletAll', 'close',
    'reviewTradeTitle', 'selectToken', 'alternativeRoute', 'localePreview'
  ];

  // Draft interface labels. Risk and execution messages stay on the existing
  // Korean and English source catalogs until the localized wording is reviewed.
  const drafts = {
    ja: '言語|現物取引|市場|取引|ウォレット|買い|売り|スワップ|最適ルート|利用可能なルート|価格チャート|保有資産|取引履歴|総資産価値（参考USD）|利用可能残高|取引詳細|取引状況|取引種類|入力数量|受取数量|取引手数料|ガス代|流動性提供者|すべて|閉じる|取引内容の確認|トークンを選択|代替ルート|翻訳プレビュー',
    'zh-Hans': '语言|现货交易|市场|交易|钱包|买入|卖出|兑换|最佳路径|当前可用路径|价格图表|资产|交易记录|总资产价值（示例 USD）|可用余额|交易详情|交易状态|交易类型|输入数量|收到数量|交易手续费|网络费用|流动性提供者|全部|关闭|确认交易详情|选择代币|备选路径|翻译预览',
    'zh-Hant': '語言|現貨交易|市場|交易|錢包|買入|賣出|兌換|最佳路徑|目前可用路徑|價格圖表|資產|交易紀錄|總資產價值（範例 USD）|可用餘額|交易詳情|交易狀態|交易類型|輸入數量|收到數量|交易手續費|網路費用|流動性提供者|全部|關閉|確認交易詳情|選擇代幣|備用路徑|翻譯預覽',
    es: 'Idioma|Mercado al contado|Mercados|Operar|Cartera|Comprar|Vender|Intercambiar|Mejor ruta|Ruta disponible|Gráfico de precios|Activos|Historial de operaciones|Valor total de activos (USD de ejemplo)|Saldo disponible|Detalle de la operación|Estado|Tipo de operación|Cantidad de entrada|Cantidad recibida|Comisión de operación|Coste de gas|Proveedores de liquidez|Todos|Cerrar|Revisar operación|Elegir token|Ruta alternativa|Vista previa de la traducción',
    fr: 'Langue|Marché au comptant|Marchés|Négocier|Portefeuille|Acheter|Vendre|Échanger|Meilleur itinéraire|Itinéraire disponible|Graphique des prix|Actifs|Historique des transactions|Valeur totale des actifs (USD fictifs)|Solde disponible|Détails de la transaction|Statut|Type de transaction|Montant saisi|Montant reçu|Frais de transaction|Frais de gaz|Fournisseurs de liquidité|Tous|Fermer|Vérifier la transaction|Choisir un jeton|Autre itinéraire|Aperçu de la traduction',
    de: 'Sprache|Spothandel|Märkte|Handeln|Wallet|Kaufen|Verkaufen|Tauschen|Beste Route|Verfügbare Route|Kurschart|Vermögenswerte|Handelsverlauf|Gesamtwert (Beispiel in USD)|Verfügbares Guthaben|Handelsdetails|Handelsstatus|Handelstyp|Eingabemenge|Erhaltene Menge|Handelsgebühr|Gaskosten|Liquiditätsanbieter|Alle|Schließen|Handel prüfen|Token auswählen|Alternative Route|Übersetzungsvorschau',
    pt: 'Idioma|Mercado à vista|Mercados|Negociar|Carteira|Comprar|Vender|Trocar|Melhor rota|Rota disponível|Gráfico de preços|Ativos|Histórico de negociações|Valor total dos ativos (USD de exemplo)|Saldo disponível|Detalhes da negociação|Estado da negociação|Tipo de negociação|Quantidade de entrada|Quantidade recebida|Taxa de negociação|Custo de gás|Provedores de liquidez|Todos|Fechar|Revisar negociação|Selecionar token|Rota alternativa|Prévia da tradução',
    it: 'Lingua|Mercato a pronti|Mercati|Negozia|Portafoglio|Compra|Vendi|Scambia|Percorso migliore|Percorso disponibile|Grafico dei prezzi|Attività|Storico delle operazioni|Valore totale (USD di esempio)|Saldo disponibile|Dettagli operazione|Stato operazione|Tipo di operazione|Quantità immessa|Quantità ricevuta|Commissione di negoziazione|Costo del gas|Fornitori di liquidità|Tutti|Chiudi|Verifica operazione|Seleziona token|Percorso alternativo|Anteprima traduzione',
    ru: 'Язык|Спотовая торговля|Рынки|Торговля|Кошелёк|Купить|Продать|Обмен|Лучший маршрут|Доступный маршрут|График цены|Активы|История сделок|Общая стоимость активов (пример в USD)|Доступный остаток|Детали сделки|Статус сделки|Тип сделки|Входное количество|Полученное количество|Торговая комиссия|Стоимость газа|Поставщики ликвидности|Все|Закрыть|Проверить сделку|Выбрать токен|Альтернативный маршрут|Предпросмотр перевода',
    id: 'Bahasa|Perdagangan spot|Pasar|Perdagangan|Dompet|Beli|Jual|Tukar|Rute terbaik|Rute tersedia|Grafik harga|Aset|Riwayat perdagangan|Nilai total aset (contoh USD)|Saldo tersedia|Detail perdagangan|Status perdagangan|Jenis perdagangan|Jumlah masukan|Jumlah diterima|Biaya perdagangan|Biaya gas|Penyedia likuiditas|Semua|Tutup|Tinjau perdagangan|Pilih token|Rute alternatif|Pratinjau terjemahan',
    vi: 'Ngôn ngữ|Giao dịch giao ngay|Thị trường|Giao dịch|Ví|Mua|Bán|Hoán đổi|Tuyến tốt nhất|Tuyến khả dụng|Biểu đồ giá|Tài sản|Lịch sử giao dịch|Tổng giá trị tài sản (USD mẫu)|Số dư khả dụng|Chi tiết giao dịch|Trạng thái giao dịch|Loại giao dịch|Số lượng nhập|Số lượng nhận|Phí giao dịch|Phí gas|Nhà cung cấp thanh khoản|Tất cả|Đóng|Kiểm tra giao dịch|Chọn token|Tuyến thay thế|Bản xem trước bản dịch',
    th: 'ภาษา|ซื้อขายสปอต|ตลาด|ซื้อขาย|กระเป๋าเงิน|ซื้อ|ขาย|แลกเปลี่ยน|เส้นทางที่ดีที่สุด|เส้นทางที่ใช้ได้|กราฟราคา|สินทรัพย์|ประวัติการซื้อขาย|มูลค่าสินทรัพย์รวม (ตัวอย่าง USD)|ยอดคงเหลือที่ใช้ได้|รายละเอียดการซื้อขาย|สถานะ|ประเภทการซื้อขาย|จำนวนที่ป้อน|จำนวนที่ได้รับ|ค่าธรรมเนียมซื้อขาย|ค่าก๊าซ|ผู้ให้สภาพคล่อง|ทั้งหมด|ปิด|ตรวจสอบการซื้อขาย|เลือกโทเคน|เส้นทางทางเลือก|ตัวอย่างคำแปล',
    hi: 'भाषा|स्पॉट ट्रेडिंग|बाज़ार|ट्रेड|वॉलेट|खरीदें|बेचें|स्वैप|सबसे अच्छा मार्ग|उपलब्ध मार्ग|मूल्य चार्ट|संपत्तियाँ|ट्रेड इतिहास|कुल संपत्ति मूल्य (नमूना USD)|उपलब्ध शेष|ट्रेड का विवरण|ट्रेड की स्थिति|ट्रेड का प्रकार|इनपुट मात्रा|प्राप्त मात्रा|ट्रेड शुल्क|गैस शुल्क|तरलता प्रदाता|सभी|बंद करें|ट्रेड की समीक्षा करें|टोकन चुनें|वैकल्पिक मार्ग|अनुवाद का पूर्वावलोकन',
    tr: 'Dil|Spot piyasa|Piyasalar|İşlem|Cüzdan|Al|Sat|Takas|En iyi rota|Mevcut rota|Fiyat grafiği|Varlıklar|İşlem geçmişi|Toplam varlık değeri (örnek USD)|Kullanılabilir bakiye|İşlem ayrıntıları|İşlem durumu|İşlem türü|Giriş miktarı|Alınan miktar|İşlem ücreti|Gaz ücreti|Likidite sağlayıcıları|Tümü|Kapat|İşlemi incele|Token seç|Alternatif rota|Çeviri önizlemesi',
    ar: 'اللغة|التداول الفوري|الأسواق|تداول|المحفظة|شراء|بيع|مبادلة|أفضل مسار|المسار المتاح|مخطط الأسعار|الأصول|سجل التداول|القيمة الإجمالية للأصول (بالدولار كمثال)|الرصيد المتاح|تفاصيل التداول|حالة التداول|نوع التداول|الكمية المدخلة|الكمية المستلمة|رسوم التداول|رسوم الغاز|مزودو السيولة|الكل|إغلاق|مراجعة التداول|اختر رمزًا|مسار بديل|معاينة الترجمة',
    ur: 'زبان|اسپاٹ ٹریڈنگ|مارکیٹس|ٹریڈ|والٹ|خریدیں|فروخت کریں|تبادلہ|بہترین راستہ|دستیاب راستہ|قیمت کا چارٹ|اثاثے|ٹریڈ کی تاریخ|اثاثوں کی کل مالیت (نمونہ USD)|دستیاب بیلنس|ٹریڈ کی تفصیلات|ٹریڈ کی حیثیت|ٹریڈ کی قسم|درج کردہ مقدار|موصول مقدار|ٹریڈ کی فیس|گیس فیس|لیکویڈیٹی فراہم کنندگان|تمام|بند کریں|ٹریڈ کا جائزہ|ٹوکن منتخب کریں|متبادل راستہ|ترجمے کا پیش منظر',
    bn: 'ভাষা|স্পট ট্রেডিং|বাজার|ট্রেড|ওয়ালেট|কিনুন|বিক্রি করুন|সোয়াপ|সেরা পথ|উপলব্ধ পথ|মূল্যের চার্ট|সম্পদ|ট্রেডের ইতিহাস|মোট সম্পদের মূল্য (নমুনা USD)|উপলব্ধ ব্যালান্স|ট্রেডের বিবরণ|ট্রেডের অবস্থা|ট্রেডের ধরন|ইনপুট পরিমাণ|প্রাপ্ত পরিমাণ|ট্রেড ফি|গ্যাস ফি|তারল্য প্রদানকারী|সব|বন্ধ করুন|ট্রেড পর্যালোচনা|টোকেন নির্বাচন|বিকল্প পথ|অনুবাদের প্রিভিউ',
    nl: 'Taal|Spothandel|Markten|Handelen|Wallet|Kopen|Verkopen|Ruilen|Beste route|Beschikbare route|Prijsgrafiek|Activa|Handelsgeschiedenis|Totale waarde (voorbeeld USD)|Beschikbaar saldo|Transactiedetails|Status|Type transactie|Ingevoerde hoeveelheid|Ontvangen hoeveelheid|Handelskosten|Gaskosten|Liquiditeitsverschaffers|Alle|Sluiten|Transactie controleren|Token kiezen|Alternatieve route|Vertaalvoorbeeld',
    ms: 'Bahasa|Dagangan spot|Pasaran|Dagangan|Dompet|Beli|Jual|Tukar|Laluan terbaik|Laluan tersedia|Carta harga|Aset|Sejarah dagangan|Jumlah nilai aset (contoh USD)|Baki tersedia|Butiran dagangan|Status dagangan|Jenis dagangan|Kuantiti input|Kuantiti diterima|Yuran dagangan|Yuran gas|Penyedia kecairan|Semua|Tutup|Semak dagangan|Pilih token|Laluan alternatif|Pratonton terjemahan'
  };

  const rtlLabels = {
    ar: {
      route: 'المسار', selectedDex: 'منصة التداول المختارة', splitRatio: 'نسبة التوزيع',
      routeExpected: 'الكمية المتوقع استلامها', routeNet: 'صافي الكمية بعد رسوم الغاز',
      routeFeeIncluded: 'الرسوم المحتسبة في الكمية المستلمة', routeGasOutput: 'رسوم الغاز بوحدة الرمز المستلم',
      sendToken: 'تدفع', receiveToken: 'تستلم', minimumReceived: 'الحد الأدنى للاستلام',
      dexFee: 'رسوم منصة التداول', estimatedGas: 'رسوم الغاز التقديرية',
      slippageTolerance: 'الانزلاق المسموح', wallet_completed: 'مكتملة', wallet_pending: 'قيد الانتظار',
      wallet_failed: 'فاشلة', walletDate: 'تاريخ التداول', searchToken: 'ابحث عن رمز',
      candleOpen: 'الافتتاح', candleHigh: 'الأعلى', candleLow: 'الأدنى', candleClose: 'الإغلاق',
      candleVolume: 'حجم التداول'
    },
    ur: {
      route: 'راستہ', selectedDex: 'منتخب ایکسچینج', splitRatio: 'تقسیم کا تناسب',
      routeExpected: 'متوقع وصولی', routeNet: 'گیس فیس کے بعد خالص وصولی',
      routeFeeIncluded: 'وصولی میں شامل فیس', routeGasOutput: 'وصول ہونے والے ٹوکن میں گیس فیس',
      sendToken: 'آپ ادا کرتے ہیں', receiveToken: 'آپ وصول کرتے ہیں', minimumReceived: 'کم از کم وصولی',
      dexFee: 'ایکسچینج فیس', estimatedGas: 'تخمینی گیس فیس',
      slippageTolerance: 'قابل قبول سلپیج', wallet_completed: 'مکمل', wallet_pending: 'زیر التوا',
      wallet_failed: 'ناکام', walletDate: 'ٹریڈ کی تاریخ', searchToken: 'ٹوکن تلاش کریں',
      candleOpen: 'ابتدائی قیمت', candleHigh: 'بلند ترین قیمت', candleLow: 'کم ترین قیمت',
      candleClose: 'اختتامی قیمت', candleVolume: 'ٹریڈ کا حجم'
    }
  };

  const entries = [
    ['ko','한국어','ko-KR'], ['en','English','en-US'],
    ['ja','日本語','ja-JP'], ['zh-Hans','简体中文','zh-CN'], ['zh-Hant','繁體中文','zh-TW'],
    ['es','Español','es-ES'], ['fr','Français','fr-FR'], ['de','Deutsch','de-DE'],
    ['pt','Português','pt-BR'], ['it','Italiano','it-IT'], ['ru','Русский','ru-RU'],
    ['id','Bahasa Indonesia','id-ID'], ['vi','Tiếng Việt','vi-VN'], ['th','ไทย','th-TH'],
    ['hi','हिन्दी','hi-IN'], ['tr','Türkçe','tr-TR'], ['ar','العربية','ar-SA','rtl'],
    ['ur','اردو','ur-PK','rtl'], ['bn','বাংলা','bn-BD'], ['nl','Nederlands','nl-NL'],
    ['ms','Bahasa Melayu','ms-MY']
  ];
  const locales = entries.map(([id, name, region, dir = 'ltr']) => {
    const values = drafts[id]?.split('|');
    if (values && values.length !== keys.length) throw new Error('Locale key mismatch: '+id);
    const messages = values && Object.freeze({...Object.fromEntries(keys.map((key, index) => [key, values[index]])), ...rtlLabels[id]});
    return Object.freeze({id, name, region, dir, preview: !!messages, messages});
  });
  window.LQCLocaleCatalog = Object.freeze(locales);
})();
