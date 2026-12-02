import { isWorkday, shiftOf, todayLog, openings, fmtShift, DAY_SHORT, MAX_WARNINGS } from './jobs.js';
import { rel, nearby, managerOf, roleOf } from './social.js';

const bossName = (w, a) => { const m = managerOf(w, a); return m ? `${m.name}, ton responsable,` : 'Ton responsable'; };
const landlordName = w => { const l = roleOf(w, 'landlord'); return l ? l.name : 'Ton propriétaire'; };
import { nextShiftText } from './actions.js';
import { MAYOR_PAY } from './gov.js';
import { festById } from './festivals.js';
import { LAWYER_FEE, JUROR_PAY } from './justice.js';

// « demain », « lundi »… pour une minute absolue
const dayWord = (w, at) => {
  const d = Math.floor(at / 1440) + 1;
  return d === w.day ? 'aujourd’hui' : d === w.day + 1 ? 'demain' : ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'][(d - 1) % 7];
};

// Les décisions arrivent par événements, et chaque événement naît d'une situation réelle :
// l'heure, le lieu, la météo, les besoins, le travail, le loyer, les gens autour.
// Chaque choix déclenche une action de actions.js (via world.perform).
//
// Champs : id, icon, title, text, choices — chacun peut être une fonction (a, w, ctx)
//   when(a, w, director) => ctx (objet ou true) si la situation est réunie, sinon null
//   urgent   passe avant le délai minimal entre deux événements
//   chance   probabilité, tirée une seule fois par jour quand la situation se présente
//   cooldown minutes avant de pouvoir revenir · once: 'day'

const OK = [{ icon: '👌', label: 'D’accord' }];
const sleepChoice = a => (a.home != null
  ? { icon: '😴', label: 'Rentrer dormir', action: 'sleep' }
  : { icon: '🥶', label: 'Dormir au métro', action: 'sleep_rough' });
const awake = o => o.doing !== 'sleep' && o.doing !== 'sleep_rough';
const npcsNear = (w, a) => nearby(w, a).filter(o => o.controller !== 'player');
const nearGrass = (w, a) => {
  const x = Math.round(a.px), y = Math.round(a.py);
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const t = w.map.tiles[y + dy] && w.map.tiles[y + dy][x + dx];
    if (t && t.ground === 'grass') return true;
  }
  return false;
};

export const EVENTS = [
  // ---------- Urgences ----------
  {
    id: 'malaise', urgent: true, icon: '😵', title: 'Tu tiens à peine debout', cooldown: 240,
    text: 'Ton énergie est à zéro. Il faut te reposer.',
    when: a => a.energy <= 1 && !a.doing,
    choices: a => [sleepChoice(a)],
  },
  {
    id: 'retard', urgent: true, icon: '📞', once: 'day',
    title: (a, w) => `${bossName(w, a)} appelle`.replace(', appelle', ' appelle'),
    text: a => `« Tu devais commencer à ${a.job.start}h. On t’attend ! »`,
    when: (a, w) => {
      if (!a.job || a.job.street || !isWorkday(a.job, w.day)) return null;
      if (a.jailUntil && w.minutes < a.jailUntil) return null; // en garde à vue ou en prison : personne n'appelle
      const s = shiftOf(a.job, w.day), log = todayLog(a.job, w.day);
      const coming = a.doing === 'work' || (a.plan && a.plan.id === 'work');
      return !coming && !log.excused && log.arrived == null && w.minutes > s.start + 20 && w.minutes < s.end - 60;
    },
    choices: [
      { icon: '💼', label: 'J’arrive !', action: 'work' },
      { icon: '🤒', label: 'Je suis malade', action: 'call_sick' },
      { icon: '🙈', label: 'Ignorer l’appel' },
    ],
  },

  // ---------- Travail ----------
  {
    id: 'reveil', icon: '⏰', title: 'Le réveil sonne', once: 'day',
    text: (a, w) => `Tu commences à ${a.job.start}h chez ${w.building(a.job.building).name}.`,
    when: (a, w) => {
      if (!a.job || a.routine || a.doing || !isWorkday(a.job, w.day)) return null;
      if (a.inside == null || a.inside !== a.home) return null;
      const s = shiftOf(a.job, w.day);
      return w.minutes >= s.start - 100 && w.minutes < s.start - 15;
    },
    choices: [
      { icon: '💼', label: 'Partir au travail', action: 'work' },
      { icon: '☕', label: 'Un café d’abord', action: 'coffee' },
      { icon: '🛋️', label: 'Encore une heure', action: 'nap' },
    ],
  },
  {
    id: 'heures_sup', icon: '⏳', title: 'Heures sup ?', once: 'day', chance: 0.35,
    text: 'Ton responsable te demande de rester deux heures de plus, payées 25 % de plus.',
    when: (a, w) => a.doing === 'work' && shiftOf(a.job, w.day).end - w.minutes < 40,
    choices: [
      { icon: '⏳', label: 'Rester 2 h', action: 'overtime' },
      { icon: '🏠', label: 'Refuser poliment' },
    ],
  },

  // ---------- Besoins ----------
  {
    id: 'faim', icon: '🍽️', title: 'Ton ventre gargouille', cooldown: 180,
    text: 'Il serait temps de manger quelque chose.',
    when: a => a.hunger > 72 && !a.doing && !a.routine,
    choices: a => [
      { icon: '🥐', label: 'Sandwich à la boulangerie', action: 'eat_bakery' },
      { icon: '🍽️', label: 'Déjeuner au café', action: 'eat_cafe' },
      ...(a.home != null ? [{ icon: '🍝', label: 'Cuisiner à la maison', action: 'eat_home' }] : []),
    ],
  },
  {
    id: 'fatigue', icon: '🥱', title: 'Coup de fatigue', cooldown: 180,
    text: 'Tes paupières sont lourdes.',
    when: a => a.energy < 22 && !a.doing && !a.routine,
    choices: a => [sleepChoice(a), { icon: '☕', label: 'Un café serré', action: 'coffee' }, { icon: '💪', label: 'Tenir bon' }],
  },
  {
    id: 'blues', icon: '😔', title: 'Coup de blues', cooldown: 720,
    text: 'Tu n’as pas trop le moral. Un peu de détente ou un ami te ferait du bien.',
    when: a => a.mood < 25 && !a.doing && !a.routine,
    choices: a => [
      ...(a.home != null ? [{ icon: '📺', label: 'Rentrer regarder la télé', action: 'watch_tv' }] : []),
      ...(a.outdoors ? [{ icon: '🪑', label: 'Souffler un moment', action: 'sit_bench' }] : []),
      { icon: '💪', label: 'Ça va passer' },
    ],
  },
  {
    id: 'dette', icon: '📉', title: 'Compte à découvert', cooldown: 1440,
    text: 'Ta banque t’envoie un message inquiet. Il va falloir travailler et dépenser moins.',
    when: a => a.money < 0,
    choices: OK,
  },

  // ---------- Les gens ----------
  {
    // Rare : seulement des amis, pas plus d'une fois tous les 3 jours par personne
    id: 'salut', icon: '👋', cooldown: 720, chance: 0.25,
    when: (a, w, d) => (a.doing ? null : npcsNear(w, a).find(o => awake(o) && rel(a, o) >= 30 && !o.doing && (d.met[o.id] == null || w.day - d.met[o.id] >= 3)) || null),
    onFire: (a, w, o, d) => { d.met[o.id] = w.day; },
    title: (a, w, o) => (rel(a, o) < 10 ? `${o.name} te fait un signe` : `${o.name} est là`),
    text: (a, w, o) => (rel(a, o) < 10
      ? 'Un visage que tu croises souvent dans le quartier.'
      : `« Salut ${a.name} ! Ça va ? »`),
    choices: (a, w, o) => [
      { icon: '💬', label: 'Discuter', action: 'talk', params: { who: o.id } },
      { icon: '👋', label: 'Saluer de loin', action: 'wave', params: { who: o.id } },
    ],
  },
  {
    id: 'invitation', icon: '🍽️', title: 'Invitation à déjeuner', cooldown: 2880, chance: 0.3,
    when: (a, w) => {
      if (a.doing || w.hour < 11.5 || w.hour >= 14) return null;
      return w.actors.find(o => o !== a && o.controller !== 'player' && rel(a, o) >= 30 && !o.doing) || null;
    },
    text: (a, w, o) => `${o.name} : « On déjeune ensemble au café ? »`,
    choices: (a, w, o) => [
      { icon: '🍽️', label: 'Avec plaisir', action: 'eat_cafe', params: { with: o.id } },
      { icon: '😅', label: 'Pas aujourd’hui' },
    ],
  },
  {
    id: 'tuyau', icon: '💡', title: 'Un tuyau', cooldown: 2880,
    when: (a, w) => {
      if (a.job) return null;
      for (const o of w.actors) {
        if (o === a || !o.job || rel(a, o) < 20) continue;
        const b = w.building(o.job.building);
        if (openings(w, b) > 0) return { o, b };
      }
      return null;
    },
    text: (a, w, { o, b }) => `${o.name} : « ${b.name} recrute à ${b.jobs.wage} €/h. Passe postuler, je dirai du bien de toi ! »`,
    choices: (a, w, { b }) => [
      { icon: '📝', label: 'Aller postuler', action: 'apply', params: { building: b.id } },
      { icon: '🙂', label: 'Merci, plus tard' },
    ],
  },

  // ---------- La rue ----------

  // ---------- La vie du quartier ----------
  {
    // Un incendie chez toi ou à ton travail
    id: 'incendie', icon: '🔥', urgent: true, cooldown: 300,
    when: (a, w) => {
      if (!w.safety) return null;
      const id = Object.keys(w.safety.fires).map(Number).find(i => i === a.home || (a.job && a.job.building === i));
      return id != null ? w.building(id) : null;
    },
    title: (a, w, b) => `Incendie : ${b.name}`,
    text: (a, w, b) => (a.job && w.building(a.job.building).type === 'firestation'
      ? 'C’est ton métier : fonce éteindre le feu !' : 'Les pompiers sont prévenus. Personne ne peut entrer tant que le feu n’est pas éteint.'),
    choices: (a, w, b) => (a.job && w.building(a.job.building).type === 'firestation'
      ? [{ icon: '🚒', label: 'J’y vais !', action: 'extinguish', params: { building: b.id } }] : OK),
  },
  {
    // Une fête commence (marché, brocante, concert…) : une invitation, une fois par fête et par jour
    id: 'fete', icon: '🎪', cooldown: 180,
    when: (a, w, d) => {
      if (!w.festivals || a.doing || a.inside != null) return null;
      d.festSeen = d.festSeen || {};
      const id = [...w.festivals.active].find(i => d.festSeen[i] !== w.day && !w.festivals.here(a, i));
      return id ? festById(id) : null;
    },
    onFire: (a, w, f, d) => { d.festSeen[f.id] = w.day; },
    title: (a, w, f) => `${f.icon} ${f.name}`,
    text: (a, w, f) => f.news,
    choices: (a, w, f) => (f.where === 'partout'
      ? [{ icon: '🎶', label: 'Super !' }]
      : [{ icon: '🚶', label: 'Y aller', action: 'goto', params: w.festivals.target(f) }, { icon: '⏳', label: 'Plus tard' }]),
  },
  {
    // Bureaux de vote ouverts et tu n'as pas encore voté (dans la rue, en journée)
    id: 'elections', icon: '🗳️', title: 'Élections municipales', once: 'day', cooldown: 600,
    when: (a, w) => {
      const g = w.gov;
      if (!g || !g.votingOpen || g.votes[a.id] || a.doing || !a.outdoors || w.hour < 9 || w.hour > 16) return null;
      const list = g.candidates.map(id => w.actorById(id)).filter(Boolean);
      return list.length ? list : null;
    },
    text: (a, w, list) => `Les bureaux de vote sont ouverts à la mairie jusqu’au ${w.gov.election === w.day ? 'soir' : `jour ${w.gov.election}`}. Candidats : ${list.map(c => c.id === w.gov.mayor ? `${c.name} (maire sortant)` : c.name).join(', ')}.`,
    choices: (a, w, list) => [
      ...list.map(c => ({ icon: '🗳️', label: `Voter ${c.name}`, action: 'vote', params: { for: c.id } })),
      { icon: '⏳', label: 'Plus tard' },
    ],
  },
  {
    // Le matin, au calme : les nouvelles des jours passés (arrivées, départs, faillites, prix)
    id: 'journal', icon: '📰', title: 'Le journal du quartier', once: 'day', cooldown: 600,
    when: (a, w, d) => {
      if (!w.city || a.doing || w.hour < 7 || w.hour > 12) return null;
      const fresh = w.city.news.filter(n => n.seq > (d.newsSeen || 0) && n.day >= w.day - 2);
      return fresh.length ? fresh : null;
    },
    onFire: (a, w, news, d) => { d.newsSeen = news[news.length - 1].seq; },
    text: (a, w, news) => news.slice(-4).map(n => `${n.icon} ${n.text}`).join('\n'),
    choices: OK,
  },
];

// Conséquences annoncées par le monde (avertissement, renvoi, loyer…)
const REASONS = {
  absence: 'Tu ne t’es pas présenté·e au travail.',
  retard: 'Tu es arrivé·e en retard.',
  'départ anticipé': 'Tu es parti·e bien avant la fin de ton service.',
};
const PUSHED = {
  jobWarning: (a, w, e) => ({
    icon: '⚠️', title: `Avertissement ${e.warnings}/${MAX_WARNINGS}`,
    text: `${managerOf(w, a) ? managerOf(w, a).name + ' : « ' : ''}${REASONS[e.reason]}${managerOf(w, a) ? ' »' : ''} Au ${MAX_WARNINGS}e avertissement, c’est le renvoi.`, choices: OK,
  }),
  caught: (a, w, e) => ({
    icon: '👮', title: `${e.cop.name} t’a vu·e`,
    text: `« Garder un portefeuille trouvé, c’est du vol. Ce sera une amende de 90 €. »`,
    choices: [{ icon: '👮', label: 'Payer l’amende', action: 'pay_fine' }],
  }),
  couple: (a, w, e) => ({ icon: '💞', title: 'En couple !', text: `Toi et ${e.partner.name}, c’est officiel. Un rendez-vous au café, un câlin… et pourquoi pas vivre ensemble ?`, choices: OK }),
  movedIn: (a, w, e) => ({ icon: '🏠', title: 'Vivre ensemble', text: `${e.partner.name} s’installe chez toi. Chaque lundi, vous partagez le loyer.`, choices: OK }),
  breakup: (a, w, e) => ({ icon: '💔', title: 'Rupture', text: `${e.partner.name} et toi, c’est terminé.`, choices: OK }),
  rentIncome: (a, w, e) => ({
    icon: '🏢', title: 'Loyers encaissés',
    text: `${e.n > 1 ? `Tes ${e.n} appartements en location t’ont` : 'Ton appartement en location t’a'} rapporté ${e.amount} € cette semaine (taxe foncière : ${e.tax} €).`,
    choices: OK,
  }),
  taxBill: (a, w, e) => ({
    icon: '🏛️', title: 'Impôts de la semaine',
    text: [
      e.income ? `${e.income} € d’impôt sur le revenu prélevés sur ton salaire (${Math.round(e.rate * 100)} %).` : '',
      e.property ? `Taxe foncière de ton logement : ${e.property} €.` : '',
    ].filter(Boolean).join(' '),
    choices: OK,
  }),
  vehicleBill: (a, w, e) => ({
    icon: '🧾', title: 'Assurance du véhicule', text: `${e.name} : ${e.amount} € d’assurance et d’entretien cette semaine.`, choices: OK,
  }),
  fired: (a, w, e) => ({
    icon: '📦', title: 'Tu es renvoyé·e',
    text: `${e.building.name} met fin à ton contrat (${e.reason}). Postule ailleurs, ou demande des tuyaux à tes connaissances.`,
    choices: OK,
  }),
  raise: (a, w, e) => ({
    icon: '📈', title: 'Augmentation !', text: `Du travail sérieux : ton salaire passe à ${e.wage} €/h.`, choices: OK,
  }),
  birthday: (a, w, e) => ({
    icon: '🎂', title: `Joyeux anniversaire ! ${e.age} ans`,
    text: 'Une année de plus ! Fête-le avec tes amis : ils apprécieront (et ton moral aussi).',
    choices: [{ icon: '🎉', label: 'Fêter mon anniversaire', action: 'birthday_party' }, { icon: '🙂', label: 'Plus tard' }],
  }),
  yearRecap: (a, w, e) => ({
    icon: '🎆', title: `Bonne année ! Bilan de l’an ${e.year}`,
    text: [
      `💶 Argent : ${e.gained >= 0 ? '+' : ''}${e.gained} € sur l’année.`,
      `⭐ ${e.xp} XP gagnés · 👥 ${e.friends} ami${e.friends > 1 ? 's' : ''} proche${e.friends > 1 ? 's' : ''}.`,
      a.job ? `💼 ${a.job.title || 'En poste'} · ${a.job.wage} €/h.` : '💼 Sans emploi : nouvelle année, nouveau départ !',
      'Feu d’artifice sur la Seine ce soir à minuit !',
    ].join('\n'),
    choices: OK,
  }),
  laidOff: (a, w, e) => ({
    icon: '📉', title: 'Licenciement économique',
    text: `${e.building.name} manque de clients et doit réduire son équipe : tu étais le dernier arrivé·e. Ce n’est pas ta faute — postule ailleurs, les commerces qui marchent recrutent.`,
    choices: OK,
  }),
  promoted: (a, w, e) => ({
    icon: '🎉', title: 'Promotion !', text: `Te voilà ${e.title} à ${e.building.name}, ${e.wage} €/h. Ton expérience paie !`, choices: OK,
  }),
  hired: (a, w, e) => ({
    icon: '🤝', title: 'Embauché·e !',
    text: `${e.building.name} t’engage à ${e.wage} €/h, ${fmtShift(a.job)} (${a.job.days.map(d => DAY_SHORT[d]).join(' ')}). Premier service ${nextShiftText(a, w)}.`,
    choices: [{ icon: '👍', label: 'Parfait, j’y serai' }, { icon: '📅', label: 'Commencer lundi prochain', action: 'job_start_monday' }],
  }),
  rentBill: (a, w, e) => ({
    icon: '🧾', title: 'Loyer de la semaine', text: `${landlordName(w)} attend ${e.amount} €.`,
    choices: [{ icon: '🧾', label: 'Payer maintenant', action: 'pay_rent' }, { icon: '⏳', label: 'Plus tard' }],
  }),
  rentReminder: (a, w) => ({
    icon: '✉️', title: `Relance de ${landlordName(w)}`,
    text: `Tu dois ${a.rentDue} €. Sans paiement sous 4 jours, c’est l’expulsion.`,
    choices: [{ icon: '🧾', label: 'Payer maintenant', action: 'pay_rent' }, { icon: '⏳', label: 'Plus tard' }],
  }),
  robbed: (a, w, e) => ({
    icon: '👛', title: e.kind === 'burgle' ? 'Cambriolé·e !' : 'On t’a volé !',
    text: `${e.amount} € ont disparu${e.kind === 'burgle' ? ' de chez toi pendant la nuit' : ' de ton portefeuille'}.${e.thief ? ` Tu as vu qui c’était : ${e.thief.name}.` : ' Tu n’as pas vu le voleur.'}`,
    choices: e.thief ? [{ icon: '📝', label: 'Porter plainte au commissariat', action: 'report' }, { icon: '🤷', label: 'Laisser tomber' }] : OK,
  }),
  arrested: (a, w, e) => ({
    icon: '⛓️', title: 'Arrêté·e !',
    text: `${e.cop ? `${e.cop.name} t’a passé les menottes. ` : ''}${e.days} jour${e.days > 1 ? 's' : ''} à la Maison d’arrêt et ${e.fine} € d’amende. Ton travail risque d’en souffrir…`,
    choices: OK,
  }),
  loyalty: (a, w, e) => ({
    icon: '⭐', title: 'Carte de fidélité',
    text: `${e.building.name} t’offre ce passage : ${e.amount} € remboursés. Merci de ta fidélité !`,
    choices: OK,
  }),
  jaywalk: (a, w, e) => ({
    icon: '🚦', title: 'Amende : traversée interdite',
    text: `${e.cop.name} : « On traverse sur les passages piétons, au feu rouge pour les voitures ! » Amende de ${e.fine} €.`,
    choices: OK,
  }),
  custody: (a, w, e) => ({
    icon: '🚔', title: 'Garde à vue',
    text: `${e.cop ? `${e.cop.name} t’a passé les menottes. ` : ''}Tu passes la nuit au commissariat. Procès au Tribunal ${dayWord(w, e.at)} à 10h : un jury de 3 habitants décidera. Un·e avocat·e augmente beaucoup tes chances.`,
    choices: [{ icon: '👩‍⚖️', label: `Engager un·e avocat·e (${LAWYER_FEE} €)`, action: 'hire_lawyer' }, { icon: '🤞', label: 'Me défendre seul·e' }],
    ttl: 600,
  }),
  jurySummons: (a, w, e) => ({
    icon: '⚖️', title: 'Convocation : juré·e',
    text: `Tu es tiré·e au sort pour le jury du procès de ${e.accused.name} (${e.accused.trial && e.accused.trial.flagrant ? 'pris·e en flagrant délit' : 'sur plainte'}), ${dayWord(w, e.at)} à 10h. Ton avis ? Indemnité : ${JUROR_PAY} €.`,
    choices: [
      { icon: '🔨', label: 'Coupable', action: 'jury_vote', params: { who: e.accused.id, verdict: 'guilty' } },
      { icon: '🕊️', label: 'Innocent·e', action: 'jury_vote', params: { who: e.accused.id, verdict: 'innocent' } },
    ],
    ttl: 600,
  }),
  verdict: (a, w, e) => ({
    icon: '⚖️', title: e.guilty ? 'Coupable' : 'Relaxé·e !',
    text: e.guilty
      ? `Le jury a voté ${e.yes} contre ${e.no}. ${e.days} jour${e.days > 1 ? 's' : ''} à la Maison d’arrêt et ${e.fine} € d’amende. Ton travail risque d’en souffrir…`
      : `Le jury a voté ${e.no} contre ${e.yes} en ta faveur${e.lawyer ? ` : merci ${e.lawyer.name} !` : '.'} Tu es libre.`,
    choices: OK,
  }),
  juryDone: (a, w, e) => ({
    icon: '⚖️', title: 'Fin du procès', text: `${e.accused.name} est ${e.guilty ? 'déclaré·e coupable' : 'relaxé·e'}. Tu touches ${JUROR_PAY} € d’indemnité de juré·e.`, choices: OK,
  }),
  bankStatement: (a, w, e) => ({
    icon: '🏦', title: 'Relevé de la banque',
    text: [
      e.interest ? `Intérêts de ton épargne : +${e.interest.toFixed(2)} € (compte : ${Math.round(e.bank)} €).` : '',
      e.paid ? `Remboursement du prêt : ${e.paid} € (reste ${Math.round(e.loan)} €).` : '',
    ].filter(Boolean).join(' '),
    choices: OK,
  }),
  released: (a, w, e) => ({ icon: '🔓', title: 'Libéré·e', text: e && e.msg ? `Tu as purgé ta peine. ${e.msg}` : 'Tu as purgé ta peine. Tu peux sortir de la Maison d’arrêt.', choices: OK }),
  fellSick: (a, w) => ({
    icon: '🤧', title: 'Tu as attrapé froid',
    text: 'Fatigue, nez qui coule… Ça passera en 3 jours, ou plus vite avec un médecin à l’hôpital.',
    choices: [{ icon: '🩺', label: 'Aller chez le médecin', action: 'consult' }, a.home != null ? { icon: '😴', label: 'Rentrer me reposer', action: 'sleep' } : { icon: '🤷', label: 'Tant pis' }],
  }),
  electionResult: (a, w, e) => ({
    icon: e.won ? '🎉' : '🏛️',
    title: e.won ? 'Tu es élu·e maire !' : e.reelected ? `${e.winner.name} réélu·e` : `${e.winner.name}, nouveau maire`,
    text: e.won
      ? `Résultats : ${e.result}. Tu touches ${MAYOR_PAY} €/semaine et tu décides des impôts et des aides, à la mairie.`
      : `Résultats : ${e.result} (${e.total} votants).`,
    choices: OK,
  }),
  bizClosed: (a, w, e) => ({
    icon: '🔒', title: 'Ton lieu de travail ferme',
    text: `${e.building.name} a fait faillite, faute de clients : ton contrat s’arrête. Un repreneur rouvrira le local dans quelques jours, et d’autres commerces recrutent.`,
    choices: OK,
  }),
  evicted: (a, w, e) => ({
    icon: '🚪', title: 'Expulsion',
    text: `Tu as perdu ton logement (${e.building.name}). Tu peux dormir au Métro Saint-Paul en attendant d’en louer un autre.`,
    choices: OK,
  }),
};

const GAP = 120; // minutes de jeu minimum entre deux événements non urgents

// Le « meneur de jeu » d'un joueur : décide quand proposer un événement.
export class EventDirector {
  constructor(world, actor) {
    this.world = world;
    this.actor = actor;
    this.active = null;
    this.queue = [];
    this.gap = 20;
    this.cool = {};
    this.lastDay = {};
    this.met = {};
    world.directors.push(this);
    for (const name of Object.keys(PUSHED)) {
      world.on(name, e => { if (e.actor === actor) this.push({ ...PUSHED[name](actor, world, e), kind: name }); });
    }
  }

  update(dt) {
    for (const k in this.cool) this.cool[k] -= dt;
    this.gap -= dt;
    if (this.active) {
      this.active.age += dt;
      if (this.active.age > this.active.ttl) this.close();
      return;
    }
    if (this.queue.length) return this.show(this.queue.shift());

    const a = this.actor, w = this.world;
    for (const ev of EVENTS) {
      if (!this.ready(ev) || (!ev.urgent && this.gap > 0)) continue;
      const ctx = ev.when(a, w, this);
      if (!ctx) continue;
      if (ev.chance != null) {
        // tirage unique : si raté, on n'y revient pas avant le délai
        this.cool[ev.id] = ev.cooldown || 240;
        this.lastDay[ev.id] = w.day;
        if (Math.random() > ev.chance) continue;
      }
      return this.fire(ev, ctx);
    }
  }

  ready(ev) {
    if ((this.cool[ev.id] || 0) > 0) return false;
    if (ev.once === 'day' && this.lastDay[ev.id] === this.world.day) return false;
    return true;
  }

  fire(ev, ctx) {
    const a = this.actor, w = this.world;
    const val = f => (typeof f === 'function' ? f(a, w, ctx, this) : f);
    this.cool[ev.id] = ev.cooldown || 240;
    this.lastDay[ev.id] = w.day;
    if (ev.onFire) ev.onFire(a, w, ctx, this);
    this.show({
      id: ev.id, urgent: !!ev.urgent, icon: ev.icon, title: val(ev.title), text: val(ev.text),
      choices: val(ev.choices), age: 0, ttl: ev.ttl || 180,
    });
  }

  // Événement imposé par le monde : il passe devant un événement ordinaire en cours.
  push(ev) {
    const inst = { ...ev, id: 'push', urgent: true, age: 0, ttl: 720 };
    if (this.active && !this.active.urgent) this.active = null;
    if (this.active) this.queue.push(inst);
    else this.show(inst);
  }

  show(inst) {
    this.active = inst;
    this.world.emit('event', inst);
  }

  check(choice) {
    if (!choice.action) return true;
    return this.world.check(this.actor, choice.action, choice.params);
  }

  choose(i) {
    const c = this.active && this.active.choices[i];
    if (!c) return { ok: false };
    if (c.action) {
      const r = this.world.perform(this.actor, c.action, c.params);
      if (!r.ok) return r;
    }
    this.close();
    return { ok: true };
  }

  close() {
    this.active = null;
    this.gap = GAP;
    this.world.emit('eventClosed');
  }
}
