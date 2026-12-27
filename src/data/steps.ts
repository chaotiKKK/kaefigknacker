export type StepHighlight = 'gap' | 'long' | 'shorts' | 'ball';
export type StepArrow = 'none' | 'push' | 'roll' | 'tilt' | 'roll90' | 'wiggle' | 'free';
export type StepGesture = 'eye' | 'push' | 'roll' | 'tilt' | 'turn' | 'wiggle' | 'spark';

export interface StepInfo {
  n: number;
  key: string;
  title: string;
  body: string;
  tip: string;
  check: string;
  gesture: StepGesture;
  highlights: StepHighlight[];
  arrow: StepArrow;
  short: string;
}

export const STEPS: StepInfo[] = [
  {
    n: 1,
    key: 'tor',
    title: 'Finde das weite Tor',
    body: 'Drehe den Käfig langsam in der Hand. Sechs Stäbe bilden sechs Lücken. Eine Lücke ist etwas breiter als alle anderen. Das ist dein Tor.',
    tip: 'Der Unterschied ist klein. Vergleiche die Lücken mit den Augen, nicht mit den Fingern. Bei manchen Nachbauten sind alle Lücken gleich breit. Dann nimm die Lücke, durch die der lange Stachel am weitesten herausragt.',
    check: 'Du hast eine Lücke gefunden, die breiter wirkt als die übrigen.',
    gesture: 'eye',
    highlights: ['gap', 'long'],
    arrow: 'none',
    short: 'Tor finden',
  },
  {
    n: 2,
    key: 'fuehren',
    title: 'Führe den langen Stachel ins Tor',
    body: 'Suche den einen Stachel, der länger ist als alle anderen. Drehe den Igel so, dass dieser Stachel durch das weite Tor zeigt. Schiebe ihn ein kleines Stück aus dem Käfig.',
    tip: 'Führe nur den langen Stachel. Ziehe nicht am ganzen Igel.',
    check: 'Der lange Stachel ragt allein durch das Tor. Die Kugel sitzt noch fast mittig.',
    gesture: 'push',
    highlights: ['gap', 'long'],
    arrow: 'push',
    short: 'Stachel ins Tor',
  },
  {
    n: 3,
    key: 'rollen',
    title: 'Rolle um den langen Stachel',
    body: 'Halte den langen Stachel fest. Drehe den Igel um ihn herum, wie eine Rolle. Nach und nach wandern zwei weitere Stacheln in dieselbe Lücke.',
    tip: 'Drehe in kleinen Schritten. Wenn etwas klemmt, gehe einen Schritt zurück und drehe anders.',
    check: 'Der Igel ist weiter aus dem Tor gewandert. Mehrere Stacheln stehen in der Lücke.',
    gesture: 'roll',
    highlights: ['long'],
    arrow: 'roll',
    short: 'Eindrehen',
  },
  {
    n: 4,
    key: 'kippen',
    title: 'Kippe nach links unten',
    body: 'Auf der Gegenseite halten jetzt zwei längere Stacheln mit. Kippe den Igel vorsichtig nach links unten, so weit es leicht geht. Die übrigen Stacheln rutschen dabei nach innen.',
    tip: 'Nach rechts lässt er sich nicht kippen. Geht es schwer, ist die Drehung noch nicht fertig.',
    check: 'Der Igel liegt schräg im Tor. Nichts klemmt.',
    gesture: 'tilt',
    highlights: ['long'],
    arrow: 'tilt',
    short: 'Kippen',
  },
  {
    n: 5,
    key: 'drehen',
    title: 'Drehe noch einmal 90° nach links',
    body: 'Drehe den Igel um 90° nach links. Die zwei längeren Stacheln auf der Rückseite kommen jetzt weiter aus dem Käfig.',
    tip: 'Die zwei langen Stacheln zeigen dir die Richtung.',
    check: 'Mehr als die Hälfte des Igels ist draußen.',
    gesture: 'turn',
    highlights: ['long'],
    arrow: 'roll90',
    short: '90° links',
  },
  {
    n: 6,
    key: 'wackeln',
    title: 'Löse den kürzesten Stachel',
    body: 'Jetzt kommt der kürzeste Stachel zuerst durch das Tor. Wackle den Igel abwechselnd hin und her, immer um den langen Stachel. So rutscht ein Stachel nach dem anderen nach.',
    tip: 'Geduld statt Kraft. Jeder Millimeter zählt.',
    check: 'Der Igel gibt immer mehr nach. Die Kugel kommt näher.',
    gesture: 'wiggle',
    highlights: ['shorts'],
    arrow: 'wiggle',
    short: 'Wackeln',
  },
  {
    n: 7,
    key: 'frei',
    title: 'Frei!',
    body: 'Zum Schluss drehst du die Kugel mit einer leichten Bewegung ganz aus dem Tor. Geschafft! Zum Einsetzen machst du dieselben Bewegungen rückwärts.',
    tip: 'Übe den Rückweg am besten sofort. Dann sitzt der Trick.',
    check: 'Der Kupferigel ist draußen. Der Käfig ist leer.',
    gesture: 'spark',
    highlights: ['ball'],
    arrow: 'free',
    short: 'Frei',
  },
];

export interface Concept {
  id: 'gap' | 'long' | 'shorts';
  label: string;
  kicker: string;
  tag: string;
  text: string;
}

export const CONCEPTS: Concept[] = [
  {
    id: 'long',
    label: 'Der lange Stachel',
    kicker: 'Die Achse',
    tag: 'Achse',
    text: 'Er ist länger als alle anderen. Er geht zuerst durch das Tor. Um ihn dreht sich der ganze Igel.',
  },
  {
    id: 'gap',
    label: 'Das Tor',
    kicker: 'Der Ausgang',
    tag: 'Tür',
    text: 'Eine Lücke zwischen zwei Stäben ist breiter als die anderen. Nur hier passt der Igel hindurch.',
  },
  {
    id: 'shorts',
    label: 'Die kurzen Stacheln',
    kicker: 'Der Feinschliff',
    tag: 'Riegel',
    text: 'Sie kommen zuletzt. Sie blockieren den Weg, bis der Igel richtig gedreht ist.',
  },
];

export const WAYPOINT_LABELS = ['Start', 'Stachel im Tor', 'Eindrehen', 'Kippen', '90° links', 'Wackeln', 'Frei'];

export const QUICK_TRICK = [
  {
    n: '01',
    title: 'Ein Tor',
    text: 'Eine Lücke ist breiter als die anderen. Sie ist der einzige Ausgang.',
  },
  {
    n: '02',
    title: 'Ein langer Stachel',
    text: 'Er gibt die Richtung vor. Er geht zuerst durch das Tor.',
  },
  {
    n: '03',
    title: 'Drehen statt ziehen',
    text: 'Der Igel rollt um den langen Stachel. Jeder Stachel folgt ihm durch die Lücke.',
  },
];
