/* data-bg.js — България, реални централи и мощности (2025).
 * Всяка стойност носи `src`. `approx:true` = приблизителна (не е официална).
 * Координатите са реални (Wikipedia/НЕК), освен където е отбелязано.
 */
(function () {
  const W = window;
  W.BG = {
    meta: {
      year: 2025,
      genTWh: 38.0,          // Ember/lowcarbonpower 2025
      demandTWh: 35.5,       // ~35–37 TWh
      nuclearTWh: 14.707,    // Wikipedia: 2025, 38 %
      coalSharePct: 22.5,    // Ember
      solarSharePct: 18.2,
      co2gPerKWh: 275,
      sources: [
        'Ember / lowcarbonpower — Bulgaria 2025 (38 TWh, nuclear 39 %, coal 22.5 %, solar 18.2 %)',
        'Wikipedia „Electricity sector in Bulgaria“ — 2 000 MW nuclear, 3.9 GW solar (2024), 702 MW wind (2023), 3 213 MW hydro (2020)',
        'Wikipedia „Списък на водноелектрическите централи в България“ — мощности и координати на ВЕЦ/ПАВЕЦ',
        'GlobalData/GEM — ТЕЦ „Марица-изток 2“ 1 602–1 630 MW',
        'GEM/wiki — батерии: Ловеч 124 MW/496 MWh (05.2025), Тенево 65/260, Бургас 600 MWh'
      ]
    },

    /* --- ядрени --- */
    nuclear: [
      { id: 'kozloduy', n: 'АЕЦ Козлодуй', en: 'Kozloduy NPP', mw: 2000, lon: 23.775, lat: 43.746,
        note: '2 × 1000 MW (блокове 5 и 6)', src: 'Wikipedia' }
    ],

    /* --- въглища (2025) --- */
    coal: [
      { id: 'me2', n: 'ТЕЦ Марица-изток 2', en: 'Maritsa East 2', mw: 1620, lon: 25.98, lat: 42.29,
        note: 'най-голямата ТЕЦ на Балканите', src: 'GlobalData 1 624 MW / GEM 1 602 MW' },
      { id: 'bobovdol', n: 'ТЕЦ Бобов дол', en: 'Bobov Dol', mw: 630, lon: 22.98, lat: 42.30,
        note: 'лигнит', src: 'GEM', approx: true },
      { id: 'republika', n: 'ТЕЦ Република', en: 'Republika', mw: 105, lon: 23.03, lat: 42.60,
        note: 'Перник', src: 'GEM', approx: true },
      { id: 'brikel', n: 'ТЕЦ Брикел', en: 'Brikel', mw: 90, lon: 25.87, lat: 42.14,
        note: 'Гълъбово', src: 'GEM', approx: true }
    ],

    /* --- хидро: големи ВЕЦ и ПАВЕЦ, реални координати --- */
    hydro: [
      { id: 'chaira', n: 'ПАВЕЦ Чаира', en: 'Chaira PSH', mw: 864, pump: 788, lon: 23.8613, lat: 42.1603,
        note: 'най-голямата ПАВЕЦ; 4 агрегата', src: 'Wikipedia' },
      { id: 'belmeken', n: 'ПАВЕЦ Белмекен', en: 'Belmeken PSH', mw: 375, pump: 375, lon: 23.8583, lat: 42.1994,
        note: 'каскада Белмекен–Сестримо–Чаира (1 599 MW)', src: 'Wikipedia' },
      { id: 'sestrimo', n: 'ВЕЦ Сестримо', en: 'Sestrimo', mw: 240, lon: 23.9158, lat: 42.2082, src: 'Wikipedia' },
      { id: 'momina', n: 'ВЕЦ Момина клисура', en: 'Momina Klisura', mw: 120, lon: 23.9494, lat: 42.2319, src: 'Wikipedia' },
      { id: 'orfei', n: 'ВЕЦ Орфей', en: 'Orfei', mw: 160, lon: 24.4476, lat: 41.9407, src: 'Wikipedia' },
      { id: 'peshtera', n: 'ВЕЦ Пещера', en: 'Peshtera', mw: 136, lon: 24.2558, lat: 42.0167, src: 'Wikipedia' },
      { id: 'ivaylovgrad', n: 'ВЕЦ Ивайловград', en: 'Ivaylovgrad', mw: 120, lon: 26.1071, lat: 41.5837, src: 'Wikipedia' },
      { id: 'kardzhali', n: 'ВЕЦ Кърджали', en: 'Kardzhali', mw: 110, lon: 25.3383, lat: 41.6326, src: 'Wikipedia' },
      { id: 'devin', n: 'ВЕЦ Девин', en: 'Devin', mw: 88, lon: 24.4250, lat: 41.7203, src: 'Wikipedia' },
      { id: 'tsankov', n: 'ВЕЦ Цанков камък', en: 'Tsankov Kamak', mw: 85, lon: 24.4217, lat: 41.8322, src: 'Wikipedia' },
      { id: 'krichim', n: 'ВЕЦ Кричим', en: 'Krichim', mw: 80, lon: 24.4716, lat: 42.0272, src: 'Wikipedia' },
      { id: 'aleko', n: 'ВЕЦ Алеко', en: 'Aleko', mw: 66, lon: 24.2889, lat: 42.1192, src: 'Wikipedia' },
      { id: 'batak', n: 'ВЕЦ Батак', en: 'Batak', mw: 47, lon: 24.1694, lat: 41.9226, src: 'Wikipedia' },
      { id: 'spanchevo', n: 'ВЕЦ Спанчево', en: 'Spanchevo', mw: 28, lon: 23.5049, lat: 41.5029, src: 'Wikipedia' },
      { id: 'pirin', n: 'ВЕЦ Пирин', en: 'Pirin', mw: 22, lon: 23.5649, lat: 41.5620, src: 'Wikipedia' },
      { id: 'popina', n: 'ВЕЦ Попина лъка', en: 'Popina Laka', mw: 22, lon: 23.3753, lat: 41.6563, src: 'Wikipedia' },
      { id: 'kokalyane', n: 'ВЕЦ Кокаляне', en: 'Kokalyane', mw: 22, lon: 23.4281, lat: 42.5839, src: 'Wikipedia' },
      { id: 'vacha1', n: 'ВЕЦ Въча 1', en: 'Vacha 1', mw: 15, lon: 24.4699, lat: 42.0341, src: 'Wikipedia' },
      { id: 'lilyanovo', n: 'ВЕЦ Лиляново', en: 'Lilyanovo', mw: 14, lon: 23.3346, lat: 41.6269, src: 'Wikipedia' },
      { id: 'sandan', n: 'ВЕЦ Сандански', en: 'Sandanski', mw: 14, lon: 23.2910, lat: 41.5857, src: 'Wikipedia' }
    ],

    /* --- ВЕИ: реални мощности, представителни локации --- */
    solar: [
      { id: 'ddpole', n: 'Солар Даго поле', en: 'Dalgo Pole', mw: 207, lon: 24.70, lat: 42.20, note: 'най-голям соларен парк', src: 'Wikipedia' },
      { id: 'verila', n: 'Солар Верила', en: 'Verila', mw: 123, lon: 23.05, lat: 42.32, src: 'Wikipedia' },
      { id: 'lovech', n: 'Солар Ловеч + батерия', en: 'Lovech solar + battery', mw: 106, lon: 24.71, lat: 43.13,
        note: 'с 124 MW / 496 MWh батерия (05.2025)', src: 'Wikipedia' }
    ],
    windClusters: [
      { id: 'kaliakra', n: 'Вятър Калиакра/Каварна', en: 'Kaliakra/Kavarna wind', mw: 300, lon: 28.30, lat: 43.40, approx: true, src: 'клъстер (~702 MW общо в страната)' },
      { id: 'suvorovo', n: 'Вятър Суворово/Варна', en: 'Suvorovo/Varna wind', mw: 250, lon: 27.60, lat: 43.33, approx: true, src: 'клъстер' },
      { id: 'sliven', n: 'Вятър Сливен/Стара планина', en: 'Sliven ridge wind', mw: 152, lon: 26.30, lat: 42.68, approx: true, src: 'клъстер' }
    ],
    batteries: [
      { id: 'batt-lovech', n: 'Батерия Ловеч', en: 'Lovech battery', mw: 124, mwh: 496, lon: 24.71, lat: 43.13, src: 'Wikipedia (05.2025)' },
      { id: 'batt-burgas', n: 'Батерия Бургас', en: 'Burgas battery', mw: 150, mwh: 600, lon: 27.47, lat: 42.50, approx: true, src: 'Wikipedia (2026)' },
      { id: 'batt-tenevo', n: 'Батерия Тенево', en: 'Tenevo battery', mw: 65, mwh: 260, lon: 26.60, lat: 42.30, approx: true, src: 'Wikipedia' }
    ],

    /* --- междусистемни връзки (приблизителни преносни капацитети) --- */
    interconnectors: [
      { to: 'RO', mw: 1000, lon: 26.10, lat: 43.85, approx: true },
      { to: 'GR', mw: 1300, lon: 24.50, lat: 41.40, approx: true },
      { to: 'TR', mw: 600, lon: 26.50, lat: 41.90, approx: true },
      { to: 'RS', mw: 700, lon: 22.90, lat: 43.30, approx: true },
      { to: 'MK', mw: 400, lon: 22.90, lat: 41.70, approx: true }
    ],

    /* --- обобщени стойности за модела (2025) --- */
    totals: { nuclearMW: 2000, coalMW: 2445, hydroMW: 3213, pshMW: 1239, pspPumpMW: 1163,
              solarMW: 3900, windMW: 702, gasMW: 400, batteryMW: 339, batteryMWh: 1356 }
  };
})();
