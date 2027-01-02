// Curated optimal hero investment breakpoints from u/Mugen_Tsukuyomi (ManuelAlcayaga)
// "Usage Tierlist & Hero Investments — November 2026" (2,000-player sample across NC/CR/TS).
// Heroes not listed here automatically fall back to guide-percentile consensus in investment-recommender-v2.ts.

export interface HeroBreakpointSpec {
  readonly optimal: {
    readonly si: number;
    readonly furn: number;
    readonly eng: number;
  };
  readonly note?: string;
}

export const HERO_OPTIMAL_BREAKPOINTS: Readonly<Record<number, HeroBreakpointSpec>> = {
  // S-Tier
  234: { optimal: { si: 40, furn: 9, eng: 60 } }, // Elthara (Highborn)
  242: { optimal: { si: 30, furn: 9, eng: 30 }, note: 'E62 LL for TS' }, // Dracula
  251: { optimal: { si: 30, furn: 9, eng: 30 }, note: '4061 for TS' }, // Athena
  253: { optimal: { si: 40, furn: 9, eng: 60 } }, // Thalassa (Highborn)
  244: { optimal: { si: 40, furn: 9, eng: 60 } }, // Hybris (Awakened)
  240: { optimal: { si: 40, furn: 9, eng: 60 } }, // Odysseus (Highborn)
  219: { optimal: { si: 40, furn: 9, eng: 60 } }, // Leviathan (Highborn)
  250: { optimal: { si: 30, furn: 9, eng: 60 } }, // Kyno

  // A-Tier
  214: { optimal: { si: 40, furn: 9, eng: 60 } }, // Envydiel (Awakened)
  199: { optimal: { si: 40, furn: 9, eng: 0 }, note: 'E60 good but not necessary' }, // Lan (Highborn)
  256: { optimal: { si: 30, furn: 9, eng: 30 } }, // Kafka Hibino
  229: { optimal: { si: 20, furn: 3, eng: 30 } }, // Gorok
  248: { optimal: { si: 40, furn: 9, eng: 60 } }, // Eluard (Awakened)
  245: { optimal: { si: 30, furn: 9, eng: 60 } }, // Misfortis

  // B-Tier
  258: { optimal: { si: 40, furn: 9, eng: 60 } }, // Theowyn (Awakened)
  221: { optimal: { si: 40, furn: 9, eng: 60 } }, // Estrilda (Awakened)
  228: { optimal: { si: 30, furn: 9, eng: 60 } }, // Skriath (Awakened)
  215: { optimal: { si: 30, furn: 9, eng: 60 } }, // Lysander
  175: { optimal: { si: 40, furn: 9, eng: 60 } }, // Lavatune
  227: { optimal: { si: 30, furn: 9, eng: 60 } }, // Talimar
  238: { optimal: { si: 40, furn: 9, eng: 60 } }, // Pippa (Awakened)
  231: { optimal: { si: 40, furn: 9, eng: 30 }, note: 'E41 HP/Haste/Dodge' }, // Begris
  65:  { optimal: { si: 20, furn: 9, eng: 30 } }, // Lorsan
  216: { optimal: { si: 30, furn: 9, eng: 60 } }, // Velufira
  218: { optimal: { si: 30, furn: 9, eng: 30 } }, // Laios
  235: { optimal: { si: 20, furn: 0, eng: 60 } }, // Tavriel
  247: { optimal: { si: 40, furn: 9, eng: 60 } }, // Judy & Punch
  211: { optimal: { si: 40, furn: 9, eng: 60 } }, // Sion

  // C-Tier
  163: { optimal: { si: 30, furn: 9, eng: 60 } }, // Daemia
  171: { optimal: { si: 30, furn: 9, eng: 30 } }, // Jerome
  195: { optimal: { si: 20, furn: 9, eng: 30 } }, // Rimuru
  252: { optimal: { si: 30, furn: 9, eng: 30 } }, // Medusa
  200: { optimal: { si: 40, furn: 9, eng: 60 } }, // Misha
  177: { optimal: { si: 30, furn: 9, eng: 60 } }, // Gavus (Awakened)
  236: { optimal: { si: 30, furn: 9, eng: 30 } }, // Saitama
  173: { optimal: { si: 30, furn: 9, eng: 60 } }, // Shemira (Awakened)
  207: { optimal: { si: 40, furn: 9, eng: 60 } }, // Skylan (Highborn)
  170: { optimal: { si: 40, furn: 9, eng: 60 } }, // Lyca (Awakened)
  232: { optimal: { si: 40, furn: 9, eng: 60 } }, // Fawkes (Awakened)
  194: { optimal: { si: 30, furn: 9, eng: 30 } }, // Shuna
  246: { optimal: { si: 40, furn: 9, eng: 60 } }, // Severin (Highborn)
  197: { optimal: { si: 40, furn: 9, eng: 60 } }, // Melion

  // D-Tier
  224: { optimal: { si: 40, furn: 9, eng: 60 } }, // Sung Jinwoo
  254: { optimal: { si: 30, furn: 9, eng: 30 } }, // Valeri
  157: { optimal: { si: 30, furn: 9, eng: 60 } }, // Maetria (Awakened)
  202: { optimal: { si: 40, furn: 9, eng: 60 } }, // Aurelia
  212: { optimal: { si: 40, furn: 9, eng: 60 } }, // Haelia (Highborn)
  209: { optimal: { si: 30, furn: 9, eng: 60 } }, // Zohra (Awakened)
  89:  { optimal: { si: 20, furn: 9, eng: 30 } }, // Flora
  210: { optimal: { si: 30, furn: 9, eng: 30 }, note: 'E60 TS only' }, // Shalltear Bloodfallen
  102: { optimal: { si: 30, furn: 9, eng: 30 } }, // Alna
  220: { optimal: { si: 40, furn: 9, eng: 30 } }, // Alvida

  // E-Tier
  230: { optimal: { si: 20, furn: 3, eng: 30 } }, // Selene
  206: { optimal: { si: 40, furn: 9, eng: 60 } }, // Knox
  182: { optimal: { si: 40, furn: 9, eng: 30 } }, // Adrian & Elyse
  185: { optimal: { si: 30, furn: 9, eng: 60 } }, // Hildwin (Highborn)
  62:  { optimal: { si: 20, furn: 9, eng: 30 } }, // Elijah & Lailah
  150: { optimal: { si: 30, furn: 9, eng: 60 } }, // Palmer
  36:  { optimal: { si: 20, furn: 0, eng: 0 } },  // Numisu
  257: { optimal: { si: 20, furn: 9, eng: 30 } }, // Kikoru Shinomiya
  208: { optimal: { si: 30, furn: 9, eng: 30 } }, // Gorren
  100: { optimal: { si: 20, furn: 9, eng: 30 } }, // QUEEN
  166: { optimal: { si: 30, furn: 9, eng: 30 } }, // Ivan

  // F-Tier
  226: { optimal: { si: 40, furn: 9, eng: 60 } }, // Kaelon (Highborn)
  217: { optimal: { si: 40, furn: 9, eng: 60 } }, // Marcille
  181: { optimal: { si: 40, furn: 9, eng: 60 } }, // Lucius (Awakened)
  169: { optimal: { si: 40, furn: 9, eng: 60 } }, // Liberta
  69:  { optimal: { si: 20, furn: 9, eng: 0 } },  // Orthros
  25:  { optimal: { si: 20, furn: 9, eng: 30 } }, // Grezhul
  9:   { optimal: { si: 20, furn: 0, eng: 0 } },  // Brutus
  222: { optimal: { si: 20, furn: 0, eng: 30 } }, // Umbriel
  179: { optimal: { si: 30, furn: 9, eng: 30 } }, // Atheus
  34:  { optimal: { si: 20, furn: 3, eng: 30 } }, // Raine
  153: { optimal: { si: 40, furn: 9, eng: 60 } }, // Belinda (Awakened)
  154: { optimal: { si: 20, furn: 9, eng: 30 } }, // Tamrus
  161: { optimal: { si: 40, furn: 9, eng: 60 } }, // Athalia (Awakened)
  97:  { optimal: { si: 30, furn: 9, eng: 30 } }, // Albedo
  73:  { optimal: { si: 30, furn: 9, eng: 30 } }, // Talene
  241: { optimal: { si: 30, furn: 9, eng: 60 } }, // Harvey
  64:  { optimal: { si: 30, furn: 9, eng: 30 } }, // Zolrath
  151: { optimal: { si: 30, furn: 0, eng: 0 } },  // Veithael
  160: { optimal: { si: 30, furn: 9, eng: 60 } }, // Rem
  239: { optimal: { si: 40, furn: 9, eng: 60 } }, // Icariel
  203: { optimal: { si: 20, furn: 9, eng: 60 } }, // Kregor
  213: { optimal: { si: 20, furn: 9, eng: 60 } }, // Mira
  205: { optimal: { si: 40, furn: 9, eng: 60 } }, // Thoran (Awakened)
  223: { optimal: { si: 40, furn: 9, eng: 60 } }, // Serenmira
};
