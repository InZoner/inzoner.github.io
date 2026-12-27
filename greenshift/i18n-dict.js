/* GreenShift — EN strings for static text that has no data-k key (G5).
   Key = the Bulgarian text node, whitespace collapsed; value = English. Applied by GSI18n.swap() in
   ui-common.js after the page's own language handler; the original node text is restored on the way back.
   Numbers stay in the Bulgarian convention in both languages (decimal comma, space-grouped thousands). */
window.GS_I18N_EN = {
  /* level bar + help titles (all pages) */
  'Ниво 1 · Дом': 'Level 1 · Home', 'Ниво 2 · Град': 'Level 2 · City', 'Ниво 3 · Държава': 'Level 3 · Country',
  'Ниво 1': 'Level 1', 'Ниво 2': 'Level 2', 'GreenShift · Ниво 3 — Държава': 'GreenShift · Level 3 — Country',
  /* speed buttons */
  '1ч': '1 h', '6ч': '6 h', '1д': '1 d', '1седм': '1 wk',
  'Шрифтове: Spectral, Inter Tight, IBM Plex Mono — SIL OFL 1.1 (fonts/LICENCE.md). Икони: It-s-Sam/energy-icons — MIT (icons-LICENSE.txt).':
    'Fonts: Spectral, Inter Tight, IBM Plex Mono — SIL OFL 1.1 (fonts/LICENCE.md). Icons: It-s-Sam/energy-icons — MIT (icons-LICENSE.txt).',

  /* ---- L1 · Home ---- */
  'Вятър': 'Wind', 'Отопление': 'Heating', 'Товар': 'Load', 'Внос': 'Import', 'Износ': 'Export',
  'Запомни това': 'Pin this', 'Гол дом': 'Bare home', 'Пълна система': 'Full system',
  'Ел. бойлер': 'Electric boiler', 'Климатик': 'Air conditioner', 'Готвене': 'Cooking',
  'Микро-вятър': 'Micro wind', 'Батерия': 'Battery', 'Кола': 'Car', 'Дял за V2G': 'V2G share', 'Град': 'City',
  'Ловеч': 'Lovech', 'София': 'Sofia', 'Пловдив': 'Plovdiv', 'Варна': 'Varna', 'Бургас': 'Burgas', 'Русе': 'Ruse',
  'Ориентация': 'Orientation', 'Юг · 35°': 'South · 35°', 'Изток-Запад': 'East-West', 'Плосък': 'Flat',
  'Терен за вятър': 'Wind terrain', 'Покрив в града (слаб)': 'Urban roof (weak)', 'Открито поле': 'Open field',
  'Студена зима (−6°C)': 'Cold winter (−6°C)', 'Изолация': 'Insulation', 'Температура': 'Temperature',
  'Отоплителни тела': 'Heat emitters', 'Подово (35°C)': 'Underfloor (35°C)', 'Радиатори (52°C)': 'Radiators (52°C)',
  'Земя': 'Ground', 'Въздух': 'Air', 'Пик от': 'Peak from', 'ч до': 'h to', 'ч': 'h',
  'Пик €/kWh': 'Peak €/kWh', 'Извън пик': 'Off-peak', 'Равна': 'Flat', 'Изкупуване': 'Export price',
  'Пик/извън пик': 'Peak/off-peak', 'Нето-измерване (1:1)': 'Net metering (1:1)',
  'Пробег': 'Distance', 'km/ден': 'km/day', 'Няма я от': 'Away from', 'Мин. заряд преди тръгване': 'Min. charge before leaving',
  'Винаги вкъщи': 'Always at home', 'Включи CAPEX': 'Include CAPEX', 'PV €/kWp': 'PV €/kWp', 'Батерия €/kWh': 'Battery €/kWh',
  'Термопомпа €': 'Heat pump €', 'V2G зарядно €': 'V2G charger €', 'Вятър €/kW': 'Wind €/kW', 'Износ бат. €/kWh': 'Battery wear €/kWh',
  'Изпълни условията с настройките — проверява се автоматично.': 'Meet the conditions with the settings — checked automatically.',
  'ян': 'Jan', 'фев': 'Feb', 'мар': 'Mar', 'апр': 'Apr', 'май': 'May', 'юни': 'Jun', 'юли': 'Jul', 'авг': 'Aug',
  'сеп': 'Sep', 'окт': 'Oct', 'ное': 'Nov', 'дек': 'Dec',
  'Производство': 'Generation', 'Нужда от топлина': 'Heat demand',
  'Данни: PVGIS (JRC/ЕС), средно 2005–2016 по час за всеки град · цени в евро · CO₂ 275 g/kWh · V2G модел по Amber × BYD (ARENA) · учебен модел, не инвестиционен съвет.':
    'Data: PVGIS (JRC/EU), hourly 2005–2016 average for each city · prices in euro · CO₂ 275 g/kWh · V2G model after Amber × BYD (ARENA) · teaching model, not investment advice.',
  'Студена зима, термопомпа, пик 18–22 ч, без кола. (източник: Novinite/ESO, 2026)':
    'Cold winter, heat pump, peak 18–22 h, no car. (source: Novinite/ESO, 2026)',

  /* ---- L2 · City ---- */
  'Хидро': 'Hydro', 'Газ CHP': 'Gas CHP', 'Въглища': 'Coal', 'Внос до': 'Imports up to', 'Вятър изложение': 'Wind exposure',
  'Термопомпи': 'Heat pumps', 'Ел. коли': 'Electric cars', 'Свързана': 'Connected', 'Островна': 'Island',
  'Температурен профил': 'Temperature profile', 'Студена −5°': 'Cold −5°', 'Нормална': 'Normal', 'Мека +4°': 'Mild +4°',
  '250 и по-малко': '250 or less', '650 и повече': '650 or more',
  'над 5 Hz/s = риск от каскад': 'above 5 Hz/s = cascade risk', 'под 2,5 = стабилно': 'below 2,5 = stable',
  'Данни: PVGIS (JRC/ЕС) 2005–2016 по час · CO₂ газ 400 g/kWh, въглища 1000 g/kWh, внос 275 g/kWh · въглеродна цена 80 €/t CO₂ · 100 000 жители, зимна седмица · учебен модел, не инвестиционен съвет.':
    'Data: PVGIS (JRC/EU) 2005–2016 hourly · CO₂ gas 400 g/kWh, coal 1000 g/kWh, imports 275 g/kWh · carbon price 80 €/t CO₂ · 100 000 residents, winter week · teaching model, not investment advice.',

  /* ---- L3 · Country ---- */
  'АЕЦ Козлодуй': 'Kozloduy NPP', 'Марица-изток': 'Maritsa East', 'Чаира': 'Chaira',
  'ПАВЕЦ': 'Pumped hydro', 'Батерии': 'Batteries', 'Ядрена': 'Nuclear', 'Симулирана година': 'Simulated year',
  'Изход от въглища': 'Coal exit', 'Солар': 'Solar', 'Нови ядрени (SMR)': 'New nuclear (SMR)',
  'Днес: 2 000 MW ядрена, 2 445 MW въглища, 3,9 GW солар, 702 MW вятър.': 'Today: 2 000 MW nuclear, 2 445 MW coal, 3,9 GW solar, 702 MW wind.',
  'Данни: Ember/lowcarbonpower 2025 · Wikipedia (АЕЦ, ВЕЦ, солар, вятър) · GlobalData/GEM (въглища) · PVGIS (слънце/вятър по час) · учебен модел, не инвестиционен съвет.':
    'Data: Ember/lowcarbonpower 2025 · Wikipedia (nuclear, hydro, solar, wind) · GlobalData/GEM (coal) · PVGIS (hourly sun/wind) · teaching model, not investment advice.',
};
