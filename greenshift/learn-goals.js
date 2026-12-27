/* GreenShift — "Learning goals" panel (per level, BG/EN).
 * Injects one collapsible <details id="learnGoals" class="lg-panel"> after the header.
 * Language: the page's own #langBtn shows the OTHER language ("EN" on BG pages,
 * "BG" on EN pages), so the current language is read from that label.
 * Re-renders whenever the label changes (MutationObserver) and on click.
 */
(function () {
  'use strict';

  var GOALS = {
    L1: {
      title: { bg: 'Цели на урока', en: 'Learning goals' },
      goals: {
        bg: [
          '[биология] Ученикът може да свърже енергията, която използва една къща, с качеството на въздуха и здравето на хората в дома и квартала.',
          '[география] Ученикът може да обясни как климатът на българските градове (студена зима, слънчеви дни) променя отоплението и производството от слънчеви панели.',
          'Ученикът може да обясни как батерията, топлинната помпа и колата (двупосочно зареждане) разпределят енергията в течение на деня.',
          'Ученикът може да сравни разходите и въглеродните емисии при различни начини на отопление и зареждане.'
        ],
        en: [
          '[biology] Students can connect the energy one house uses with air quality and the health of the people living in it and nearby.',
          '[geography] Students can explain how the climate of Bulgarian cities (cold winters, sunny days) changes heating needs and rooftop solar output.',
          'Students can explain how the battery, the heat pump and an EV (two-way charging) share energy over the course of a day.',
          'Students can compare costs and carbon dioxide emissions for different ways of heating and charging.'
        ]
      },
      predict: {
        bg: 'Предвиди първо: ако къщата разчита само на слънчевите панели, кога ще има най-голям проблем и защо?',
        en: 'Predict first: if the house relied only on its solar panels, when would the biggest problem appear and why?'
      }
    },
    L2: {
      title: { bg: 'Цели на урока', en: 'Learning goals' },
      goals: {
        bg: [
          '[биология] Ученикът може да свърже замърсяването с фини прахови частици (PM) от отопление и транспорт със здравето на жителите и уязвимите групи.',
          '[география] Ученикът може да обясни как местоположението, климатът и наличната земя и вода на града определят кои източници са реалистични.',
          'Ученикът може да обясни как се балансира мрежата на всеки час и какво означава промяна на честотата.',
          'Ученикът може да опише как студено, облачно и безветрено зимно затишие променя избора на източници и съхранението.'
        ],
        en: [
          '[biology] Students can link fine particulate pollution (PM) from heating and traffic to the health of residents, especially vulnerable groups.',
          '[geography] Students can explain how the city\'s location, climate, and available land and water decide which sources are realistic.',
          'Students can explain how the grid is balanced hour by hour and what a change in frequency means.',
          'Students can describe how a cold, cloudy, windless winter spell changes the choice of sources and of storage.'
        ]
      },
      predict: {
        bg: 'Предвиди първо: кой източник ще покрие студената сутрин без вятър и слънце и какво ще се случи с прахта?',
        en: 'Predict first: which source will cover a cold, windless, sunless winter morning, and what will happen to the dust?'
      }
    },
    L3: {
      title: { bg: 'Цели на урока', en: 'Learning goals' },
      goals: {
        bg: [
          'Ученикът може да опише как изходът от въглищата, атомната енергия, слънцето, вятърът и съхранението променят състава на системата през годината.',
          '[биология] Ученикът може да свърже работата на въглищните централи с прахта, качеството на въздуха, водата и екосистемите около тях.',
          '[география] Ученикът може да обясни как положението на България, съседните държави и връзките между системите влияят на износа и вноса на ток.',
          'Ученикът може да сравни разходите за земя, вода и отпадъци при различните източници и да защити избор с доказателства.'
        ],
        en: [
          'Students can describe how a coal exit, nuclear power, solar, wind and storage change the mix of the system over the year.',
          '[biology] Students can link coal plant operation with dust, air quality, water and the ecosystems around them.',
          '[geography] Students can explain how Bulgaria\'s position, its neighbouring countries and the links between grids affect electricity exports and imports.',
          'Students can compare land, water and waste costs across sources and defend a choice with evidence.'
        ]
      },
      predict: {
        bg: 'Предвиди първо: ако въглищните централи спрат, кой източник ще ги замести и как ще се промени дима и прахта над градовете?',
        en: 'Predict first: if the coal plants stop, which source will replace them, and how will smoke and dust over the cities change?'
      }
    }
  };

  function detectLevel() {
    var p = (location.pathname || '').toLowerCase();
    if (/city\.html$/.test(p)) return 'L2';
    if (/level3\.html$/.test(p)) return 'L3';
    return 'L1';
  }

  function isEnglish() {
    var btn = document.getElementById('langBtn');
    if (btn) return btn.textContent.trim() === 'BG';
    return document.documentElement.lang === 'en';
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var STYLE_ID = 'lg-style';
  var CSS = [
    '.lg-panel{width:calc(100% - 32px);max-width:1368px;margin:14px auto 0;',
    'background:#0f1a24;color:#e9f2f9;border:1px solid #2c4a5e;border-radius:12px;',
    'font-size:17px;line-height:1.5;box-sizing:border-box}',
    '.lg-panel>summary{cursor:pointer;list-style:none;padding:12px 16px;font-weight:700;',
    'font-size:19px;color:#9be7bd;user-select:none}',
    '.lg-panel>summary::-webkit-details-marker{display:none}',
    '.lg-panel>summary::before{content:"\\25B8";display:inline-block;margin-right:10px;transition:transform .15s}',
    '.lg-panel[open]>summary::before{transform:rotate(90deg)}',
    '.lg-panel>summary:focus-visible{outline:3px solid #9be7bd;outline-offset:2px;border-radius:8px}',
    '.lg-body{padding:0 18px 14px 18px}',
    '.lg-list{margin:4px 0 12px 0;padding-left:22px}',
    '.lg-list li{margin:6px 0}',
    '.lg-tag{font-weight:700;color:#ffd27a}',
    '.lg-predict{margin:0;padding:10px 14px;border-left:4px solid #ffd27a;background:#1a2834;border-radius:8px;font-size:18px}',
    '.lg-predict b{color:#ffd27a}',
    '@media(max-width:700px){.lg-panel{width:calc(100% - 20px);font-size:15px}.lg-panel>summary{font-size:17px}}',
    'body.present .lg-panel{max-width:none}'
  ].join('');

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = el('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function render(panel, level, en) {
    var d = GOALS[level];
    var lg = en ? 'en' : 'bg';
    panel.setAttribute('lang', en ? 'en' : 'bg');
    panel.replaceChildren();

    var sum = el('summary', null, d.title[lg]);
    panel.appendChild(sum);

    var body = el('div', 'lg-body');
    var ul = el('ul', 'lg-list');
    d.goals[lg].forEach(function (text) {
      var li = el('li');
      var m = text.match(/^\[(биология|география|biology|geography)\]\s*(.*)$/);
      if (m) {
        li.appendChild(el('span', 'lg-tag', '[' + m[1] + '] '));
        li.appendChild(document.createTextNode(m[2]));
      } else {
        li.appendChild(document.createTextNode(text));
      }
      ul.appendChild(li);
    });
    body.appendChild(ul);

    var p = el('p', 'lg-predict');
    var b = el('b', null, en ? 'Predict first: ' : 'Предвиди първо: ');
    p.appendChild(b);
    var rest = d.predict[lg].replace(/^(Predict first:|Предвиди първо:)\s*/, '');
    p.appendChild(document.createTextNode(rest));
    body.appendChild(p);

    panel.appendChild(body);
  }

  function init() {
    if (document.querySelector('#learnGoals.lg-panel')) return;
    var header = document.querySelector('header.topbar') || document.querySelector('header');
    if (!header) return;

    ensureStyle();
    var level = detectLevel();
    var panel = el('details', 'lg-panel');
    panel.id = 'learnGoals';
    render(panel, level, isEnglish());
    header.insertAdjacentElement('afterend', panel);

    // Re-render when the page's language button label changes.
    var btn = document.getElementById('langBtn');
    var refresh = function () { render(panel, level, isEnglish()); };
    if (btn && window.MutationObserver) {
      new MutationObserver(refresh).observe(btn, { childList: true, characterData: true, subtree: true });
    }
    if (btn) btn.addEventListener('click', function () { setTimeout(refresh, 0); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
