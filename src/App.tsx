import { useState, useMemo, useEffect, useRef } from 'react';
import { 
  Printer, 
  Plus, 
  ChevronLeft, 
  ChevronRight, 
  UserPlus, 
  Clock, 
  Search,
  Edit2,
  Trash2,
  Wifi,
  WifiOff,
  BookUser,
  BookOpen,
  Share2,
  Calendar as CalendarIcon,
  CalendarPlus,
  FileText,
  ShieldCheck,
  MapPin,
  GripVertical,
  Archive,
  ArchiveRestore,
  Filter,
  Check,
  Lock,
  Unlock,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Package,
  ChevronUp,
  ChevronDown,
  X
} from 'lucide-react';
import type { Appointment, DailyNote, Contact } from './types';
import { INITIAL_APPOINTMENTS, INITIAL_DAILY_NOTES, INITIAL_CONTACTS } from './initialData';
import { 
  formatDayTitle, 
  formatHeaderDate, 
  formatTimestamp, 
  getDaysBetween,
  parseISODate,
  toISODate 
} from './utils/dateUtils';
import { getGoogleCalendarUrl, downloadICS } from './utils/calendarUtils';
import { supabase, isSupabaseConfigured } from './lib/supabase';
import { AppointmentModal } from './components/AppointmentModal';
import { DailyNoteModal } from './components/DailyNoteModal';
import { ContactsModal } from './components/ContactsModal';
import { ShareModal } from './components/ShareModal';
import { GatehouseModal } from './components/GatehouseModal';
import { PinModal } from './components/PinModal';
import { ProjectManualView } from './components/ProjectManualView';
import { IncomingOrdersModal } from './components/IncomingOrdersModal';
import { InSedeIcon, UscitaIcon } from './components/CategoryIcons';
import { usePortineriaShifts, getPortineriaUrlForDate, isShiftActiveNow } from './utils/portineriaShifts';
import {
  portineriaSupabase,
  syncDateToPortineria,
  fetchPortineriaStatusMapForDates,
  isEndOfDayPassed,
  CLOUD_KEY_APPUNTAMENTI_PREFIX,
  type PortineriaAppointmentItem,
} from './utils/portineriaSync';
import {
  ensureDemoOrdersSeeded,
  fetchIncomingOrders,
  saveIncomingOrders,
  CLOUD_KEY_ORDINI_IN_ARRIVO,
  type IncomingOrder,
} from './utils/incomingOrdersSync';

// Nome applicazione configurabile (pronto per essere personalizzato su indicazione della segreteria)
export const APP_NAME = 'AGENDA SEGRETERIA';
export const APP_SUBTITLE = 'Direzione';
export const CREDIT_LABEL = 'Sviluppo e supporto: Michele Torre';

export const SECRET_PIN = '2912';

function isMobileInitial(): boolean {
  if (typeof window === 'undefined') return false;
  const search = window.location.search || '';
  const hash = window.location.hash || '';
  const hasMobileParam = (
    search.includes('vista=mobile') ||
    hash.includes('vista=mobile') ||
    hash.includes('mobile')
  );
  return hasMobileParam || window.innerWidth < 768;
}

// Normalizzazione automatica delle sigle storiche
function normalizeReferents(list: Appointment[]): { changed: boolean; updated: Appointment[] } {
  let changed = false;
  const updated = list.map((a) => {
    let ref = a.referent || '';
    let mod = false;
    if (ref === 'MC') { ref = 'Monte Citorio'; mod = true; }
    else if (ref === 'Giulia') { ref = 'Via Giulia'; mod = true; }
    else if (ref === 'Risorg') { ref = 'Risorgimento'; mod = true; }
    if (mod) {
      changed = true;
      return { ...a, referent: ref };
    }
    return a;
  });
  return { changed, updated };
}

export default function App() {
  // Modalità di visualizzazione: Gestione (desktop) vs Consultazione (mobile / sola lettura)
  const [isMobileMode, setIsMobileMode] = useState<boolean>(() => isMobileInitial());
  const [isAdminUnlocked, setIsAdminUnlocked] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return sessionStorage.getItem('agenda_admin_unlocked') === 'true';
  });
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);

  // Data e Appuntamenti (con fallback localStorage)
  const [appointments, setAppointments] = useState<Appointment[]>(() => {
    const saved = localStorage.getItem('agenda_appointments');
    const list = saved ? JSON.parse(saved) : INITIAL_APPOINTMENTS;
    const { updated } = normalizeReferents(list);
    return updated;
  });

  const [dailyNotes, setDailyNotes] = useState<DailyNote[]>(() => {
    const saved = localStorage.getItem('agenda_daily_notes');
    return saved ? JSON.parse(saved) : INITIAL_DAILY_NOTES;
  });

  const [contacts, setContacts] = useState<Contact[]>(() => {
    const saved = localStorage.getItem('agenda_contacts');
    if (!saved) return INITIAL_CONTACTS;
    try {
      return JSON.parse(saved);
    } catch {
      return INITIAL_CONTACTS;
    }
  });

  const [lastUpdateDate, setLastUpdateDate] = useState<Date>(new Date());

  // Visualizzazione e navigazione (default dinamico alla data odierna)
    // Visualizzazione e navigazione tramite intervallo continuo "Da ... A ..."
  const [startDateStr, setStartDateStr] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const urlParams = new URLSearchParams(window.location.search);
      const urlDate = urlParams.get('data');
      if (urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate)) {
        return urlDate;
      }
    }
    return toISODate(new Date());
  });

  const [endDateStr, setEndDateStr] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const urlParams = new URLSearchParams(window.location.search);
      const urlDate = urlParams.get('data');
      if (urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate)) {
        const d = parseISODate(urlDate);
        d.setDate(d.getDate() + 13);
        return toISODate(d);
      }
    }
    const d = new Date();
    d.setDate(d.getDate() + 13);
    return toISODate(d);
  });

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeSearchIdx, setActiveSearchIdx] = useState<number>(0);

  // Stato sospensione remota istantanea (sincronizzata via Supabase Realtime su __agenda_sospesa__)
  const [isAppSuspended, setIsAppSuspended] = useState<boolean>(true);
  const [adminBypass, setAdminBypass] = useState<boolean>(false);
  const [showAdminUnlockInput, setShowAdminUnlockInput] = useState<boolean>(false);
  const [adminUnlockPin, setAdminUnlockPin] = useState<string>('');
  const [adminUnlockError, setAdminUnlockError] = useState<boolean>(false);

  // Filtri vista
  const [onlyDaysWithContent, setOnlyDaysWithContent] = useState<boolean>(true); // Nasconde giorni vuoti
  const [showConcluded, setShowConcluded] = useState<boolean>(false); // Mostra archivio conclusi
  const [showGatehouseOnly, setShowGatehouseOnly] = useState<boolean>(false); // Mostra voci solo portineria
  const [showMobilePastDays, setShowMobilePastDays] = useState<boolean>(false); // Mostra giorni precedenti su mobile

  // Ricerca stile Word su tutta l'agenda: lista cronologica di tutte le occorrenze
  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return appointments
      .filter((a) => {
        if (!showConcluded && a.is_concluded) return false;
        if (!showGatehouseOnly && a.gatehouse_only) return false;
        return (
          a.title.toLowerCase().includes(q) ||
          (a.referent && a.referent.toLowerCase().includes(q)) ||
          (a.side_note && a.side_note.toLowerCase().includes(q)) ||
          (a.location && a.location.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const cmp = a.date.localeCompare(b.date);
        if (cmp !== 0) return cmp;
        return (a.order_index ?? 0) - (b.order_index ?? 0);
      });
  }, [appointments, searchQuery, showConcluded, showGatehouseOnly]);

  const activeSearchMatchId =
    searchMatches.length > 0 ? searchMatches[Math.min(activeSearchIdx, searchMatches.length - 1)]?.id ?? null : null;

  const jumpToSearchMatch = (idx: number, matchesOverride?: Appointment[]) => {
    const list = matchesOverride || searchMatches;
    if (list.length === 0) return;
    const normalizedIdx = ((idx % list.length) + list.length) % list.length;
    const target = list[normalizedIdx];
    setActiveSearchIdx(normalizedIdx);
    if (target.date < startDateStr || target.date > endDateStr) {
      const currentSpanDays = Math.max(13, getDaysBetween(startDateStr, endDateStr).length - 1);
      const nextEnd = parseISODate(target.date);
      nextEnd.setDate(nextEnd.getDate() + currentSpanDays);
      setStartDateStr(target.date);
      setEndDateStr(toISODate(nextEnd));
    }
    setTimeout(() => {
      document.getElementById(`app-${target.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 90);
  };

  useEffect(() => {
    if (!searchQuery.trim() || searchMatches.length === 0) {
      setActiveSearchIdx(0);
      return;
    }
    const firstVisibleOrUpcoming = searchMatches.findIndex((a) => a.date >= startDateStr);
    const startIdx = firstVisibleOrUpcoming >= 0 ? firstVisibleOrUpcoming : 0;
    jumpToSearchMatch(startIdx, searchMatches);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  const highlightSearchText = (text: string, isCurrentMatch: boolean) => {
    const q = searchQuery.trim();
    if (!q || !text) return text;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
    if (parts.length <= 1) return text;
    return parts.map((part, i) =>
      part.toLowerCase() === q.toLowerCase() ? (
        <mark
          key={i}
          className={
            isCurrentMatch
              ? 'bg-amber-400 text-slate-950 font-bold rounded-xs px-0.5'
              : 'bg-yellow-200 text-slate-950 rounded-xs px-0.5'
          }
        >
          {part}
        </mark>
      ) : (
        part
      )
    );
  };

  // Custodi in servizio in portineria per la data consultata (sincronizzati in tempo reale dal database Cloud di Turni Portineria)
  const activeGateShifts = usePortineriaShifts(startDateStr);
  const todayIso = toISODate(new Date());
  const todayGateShifts = usePortineriaShifts(todayIso);

  // Drag & drop state
  const [draggedAppId, setDraggedAppId] = useState<string | null>(null);
  const [dragOverDay, setDragOverDay] = useState<string | null>(null);

  // Modali
  const [isAppModalOpen, setIsAppModalOpen] = useState(false);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [modalDefaultDate, setModalDefaultDate] = useState<string>('');

  const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<DailyNote | null>(null);

  const [isContactsModalOpen, setIsContactsModalOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isGatehouseModalOpen, setIsGatehouseModalOpen] = useState(false);
  const [isOrdersModalOpen, setIsOrdersModalOpen] = useState(false);
  const [incomingOrders, setIncomingOrders] = useState<IncomingOrder[]>([]);
  const [isManualViewOpen, setIsManualViewOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const s = window.location.search || '';
    const h = window.location.hash || '';
    return s.includes('vista=manuale') || s.includes('vista=dossier') || h.includes('manuale') || h.includes('dossier');
  });

  // Monitoraggio dinamico larghezza schermo (mobile vs desktop)
  useEffect(() => {
    const handleResize = () => {
      setIsMobileMode(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Caricamento e Realtime con Supabase
  useEffect(() => {
    const client = supabase;
    if (!isSupabaseConfigured || !client) return;

    const fetchSupabaseData = async () => {
      try {
        const { data: appsData } = await client.from('appointments').select('*').order('date', { ascending: true });
        if (appsData && appsData.length > 0) {
          const { changed, updated } = normalizeReferents(appsData);
          setAppointments(updated);
          localStorage.setItem('agenda_appointments', JSON.stringify(updated));
          if (changed) {
            for (const app of updated) {
              if (app.referent === 'Monte Citorio' || app.referent === 'Via Giulia' || app.referent === 'Risorgimento') {
                await client.from('appointments').upsert(app);
              }
            }
          }
        }

        const { data: notesData } = await client.from('daily_notes').select('*').order('start_date', { ascending: true });
        if (notesData && notesData.length > 0) {
          setDailyNotes(notesData);
          localStorage.setItem('agenda_daily_notes', JSON.stringify(notesData));
        }

        const { data: contactsData, error: contactsErr } = await client
          .from('contacts')
          .select('*')
          .order('name', { ascending: true });

        if (!contactsErr && contactsData) {
          // Supabase è la sorgente unica di verità: deduplica per sicurezza per nome
          const seenNames = new Set<string>();
          const cleanContacts: Contact[] = [];
          for (const c of contactsData) {
            const key = (c.name || '').toLowerCase().trim();
            if (key && !seenNames.has(key)) {
              seenNames.add(key);
              cleanContacts.push(c);
            }
          }

          setContacts(cleanContacts);
          localStorage.setItem('agenda_contacts', JSON.stringify(cleanContacts));
        }

        setLastUpdateDate(new Date());
      } catch (err) {
        console.warn('Fallback a storage locale:', err);
      }
    };

    fetchSupabaseData();

    // Sottoscrizione Realtime
    const channel = client
      .channel('agenda-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'appointments' }, () => {
        fetchSupabaseData();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_notes' }, () => {
        fetchSupabaseData();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contacts' }, () => {
        fetchSupabaseData();
      })
      .subscribe();

    return () => {
      client.removeChannel(channel);
    };
  }, []);

  // Salva su LocalStorage
  useEffect(() => {
    localStorage.setItem('agenda_appointments', JSON.stringify(appointments));
  }, [appointments]);

  useEffect(() => {
    localStorage.setItem('agenda_daily_notes', JSON.stringify(dailyNotes));
  }, [dailyNotes]);

  useEffect(() => {
    localStorage.setItem('agenda_contacts', JSON.stringify(contacts));
  }, [contacts]);

    // Calcola la data dell'ultimo appuntamento inserito nel database
  const latestAppointmentDate = useMemo(() => {
    if (appointments.length === 0) return startDateStr;
    return appointments.reduce((max, a) => (a.date > max ? a.date : max), startDateStr);
  }, [appointments, startDateStr]);

  // Lista base dei giorni nell'intervallo continuo selezionato
  const visibleDays = useMemo(() => {
    return getDaysBetween(startDateStr, endDateStr);
  }, [startDateStr, endDateStr]);

  const daysCount = visibleDays.length;

  // Mappa del numero di appuntamenti per data (per evidenziare il calendario)
  const appsCountByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of appointments) {
      if ((!a.is_concluded || showConcluded) && (!a.gatehouse_only || showGatehouseOnly)) {
        map.set(a.date, (map.get(a.date) || 0) + 1);
      }
    }
    return map;
  }, [appointments, showConcluded, showGatehouseOnly]);

  // In modalità Desktop l'editing è sempre attivo; su Mobile si attiva col lucchetto (PIN 1967)
  const canEdit = !isMobileMode || isAdminUnlocked;

  // Giorni effettivamente visualizzati:
  // - Su Mobile: agenda perpetua scrollabile da OGGI fino a fine agenda (o inclusi giorni precedenti se attivato)
  // - Su Desktop: intervallo selezionato nel selettore date
  const displayDays = useMemo(() => {
    if (isMobileMode) {
      const currTodayIso = toISODate(new Date());
      let minDate = currTodayIso;
      let maxDate = currTodayIso;

      if (showMobilePastDays) {
        for (const a of appointments) {
          if ((showConcluded || !a.is_concluded) && (!a.gatehouse_only || showGatehouseOnly) && a.date < minDate) {
            minDate = a.date;
          }
        }
        for (const n of dailyNotes) {
          if (n.start_date < minDate) minDate = n.start_date;
        }
      }

      for (const a of appointments) {
        if ((showConcluded || !a.is_concluded) && (!a.gatehouse_only || showGatehouseOnly) && a.date > maxDate) {
          maxDate = a.date;
        }
      }
      for (const n of dailyNotes) {
        if (n.end_date > maxDate) maxDate = n.end_date;
      }

      const allSpanDays = getDaysBetween(minDate, maxDate);
      const busyDays = allSpanDays.filter((isoDay) => {
        const hasApps = appointments.some(
          (a) => a.date === isoDay && (showConcluded || !a.is_concluded) && (!a.gatehouse_only || showGatehouseOnly)
        );
        const hasNotes = dailyNotes.some(
          (n) => isoDay >= n.start_date && isoDay <= n.end_date
        );
        return hasApps || hasNotes || (showMobilePastDays && isoDay === currTodayIso);
      });
      return busyDays.length > 0 ? busyDays : [currTodayIso];
    }

    if (!onlyDaysWithContent) return visibleDays;
    const filtered = visibleDays.filter((isoDay) => {
      const hasApps = appointments.some(
        (a) => a.date === isoDay && (showConcluded || !a.is_concluded) && (!a.gatehouse_only || showGatehouseOnly)
      );
      const hasNotes = dailyNotes.some(
        (n) => isoDay >= n.start_date && isoDay <= n.end_date
      );
      return hasApps || hasNotes;
    });
    return filtered.length > 0 ? filtered : visibleDays.slice(0, 1);
  }, [isMobileMode, showMobilePastDays, visibleDays, appointments, dailyNotes, onlyDaysWithContent, showConcluded, showGatehouseOnly]);

  const pastBusyDaysCount = useMemo(() => {
    const currTodayIso = toISODate(new Date());
    const pastDates = new Set<string>();
    for (const a of appointments) {
      if (a.date < currTodayIso && (showConcluded || !a.is_concluded) && (!a.gatehouse_only || showGatehouseOnly)) {
        pastDates.add(a.date);
      }
    }
    return pastDates.size;
  }, [appointments, showConcluded, showGatehouseOnly]);

  const concludedCount = useMemo(() => {
    return appointments.filter((a) => a.is_concluded).length;
  }, [appointments]);

  const gatehouseOnlyCount = useMemo(() => {
    return appointments.filter((a) => a.gatehouse_only && !a.is_concluded).length;
  }, [appointments]);

  // Mappa in tempo reale dello stato arrivi degli appuntamenti su Supabase Portineria
  const [portineriaArrivalMap, setPortineriaArrivalMap] = useState<Map<string, PortineriaAppointmentItem>>(new Map());

  useEffect(() => {
    let isMounted = true;

    // Raccoglie tutte le date rilevanti: giorni visibili + tutte le date con for_gatehouse attivo
    const gatehouseDates = appointments
      .filter((a) => a.for_gatehouse)
      .map((a) => a.date);
    const uniqueDates = Array.from(new Set([...displayDays, ...gatehouseDates]));

    const loadStatuses = async () => {
      if (uniqueDates.length === 0) return;
      const statusMap = await fetchPortineriaStatusMapForDates(uniqueDates);
      if (isMounted) {
        setPortineriaArrivalMap(statusMap);
      }
    };

    loadStatuses();

    // Sottoscrizione Realtime alla tabella registro_segnalazioni del database di Portineria
    const channel = portineriaSupabase
      .channel('agenda-portineria-status-channel')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'registro_segnalazioni',
        },
        (payload) => {
          const newRow = payload.new as { data_str?: string; segnalazioni?: PortineriaAppointmentItem[] } | null;
          if (
            newRow &&
            newRow.data_str &&
            newRow.data_str.startsWith(CLOUD_KEY_APPUNTAMENTI_PREFIX) &&
            Array.isArray(newRow.segnalazioni)
          ) {
            setPortineriaArrivalMap((prev) => {
              const next = new Map(prev);
              for (const item of newRow.segnalazioni!) {
                if (item && item.id) {
                  next.set(item.id, item);
                }
              }
              return next;
            });
          } else if (newRow && newRow.data_str === CLOUD_KEY_ORDINI_IN_ARRIVO && Array.isArray(newRow.segnalazioni)) {
            setIncomingOrders(newRow.segnalazioni as unknown as IncomingOrder[]);
          } else if (newRow && newRow.data_str === '__agenda_sospesa__' && Array.isArray(newRow.segnalazioni)) {
            const row = newRow.segnalazioni[0] as { suspended?: boolean } | undefined;
            setIsAppSuspended(Boolean(row?.suspended));
          }
        }
      )
      .subscribe();

    return () => {
      isMounted = false;
      portineriaSupabase.removeChannel(channel);
    };
  }, [displayDays, appointments]);

  // Verifica iniziale stato sospensione remota
  useEffect(() => {
    let active = true;
    portineriaSupabase
      .from('registro_segnalazioni')
      .select('segnalazioni')
      .eq('data_str', '__agenda_sospesa__')
      .maybeSingle()
      .then(({ data }) => {
        if (!active) return;
        const row = Array.isArray(data?.segnalazioni) ? (data.segnalazioni[0] as { suspended?: boolean } | undefined) : undefined;
        setIsAppSuspended(Boolean(row?.suspended));
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSetRemoteSuspension = async (suspended: boolean) => {
    setIsAppSuspended(suspended);
    if (suspended) {
      setAdminBypass(false);
    }
    await portineriaSupabase.from('registro_segnalazioni').upsert(
      {
        data_str: '__agenda_sospesa__',
        segnalazioni: [{ suspended, updatedAt: new Date().toISOString() }],
        note_generali: 'Stato sospensione temporanea Agenda Segreteria',
        ultimo_aggiornamento: new Date().toISOString(),
      },
      { onConflict: 'data_str' }
    );
  };

  // Caricamento iniziale ordini in arrivo (con seed demo se ancora vuoto)
  useEffect(() => {
    ensureDemoOrdersSeeded().then((list) => {
      setIncomingOrders(list);
    });
  }, []);

  const handleSaveIncomingOrders = async (nextOrders: IncomingOrder[]) => {
    setIncomingOrders(nextOrders);
    await saveIncomingOrders(nextOrders);
  };

  const handleRefreshIncomingOrders = async () => {
    const list = await fetchIncomingOrders();
    setIncomingOrders(list);
  };

  // Sincronizzazione automatica su Portineria di tutti gli appuntamenti da oggi in poi già spuntati
  useEffect(() => {
    if (appointments.length === 0) return;
    const todayStr = toISODate(new Date());
    const activeDates = Array.from(
      new Set(
        appointments
          .filter((a) => a.date >= todayStr && a.for_gatehouse && !a.is_concluded)
          .map((a) => a.date)
      )
    );

    for (const d of activeDates) {
      syncDateToPortineria(d, appointments);
    }
  }, [appointments]);

  const handlePinSuccess = () => {
    sessionStorage.setItem('agenda_admin_unlocked', 'true');
    setIsAdminUnlocked(true);
  };

  const handleLockAdmin = () => {
    sessionStorage.removeItem('agenda_admin_unlocked');
    setIsAdminUnlocked(false);
  };

  // Handlers Navigazione Temporale a blocchi
  const handlePrevRange = () => {
    const diff = Math.max(1, daysCount);
    const s = parseISODate(startDateStr);
    s.setDate(s.getDate() - diff);
    const e = parseISODate(endDateStr);
    e.setDate(e.getDate() - diff);
    setStartDateStr(toISODate(s));
    setEndDateStr(toISODate(e));
  };

  const handleNextRange = () => {
    const diff = Math.max(1, daysCount);
    const s = parseISODate(startDateStr);
    s.setDate(s.getDate() + diff);
    const e = parseISODate(endDateStr);
    e.setDate(e.getDate() + diff);
    setStartDateStr(toISODate(s));
    setEndDateStr(toISODate(e));
  };

  // CRUD Appuntamenti con posizionamento in basso e salvataggio
  const handleSaveAppointment = async (app: Appointment) => {
    // Se order_index non è definito, posizionalo in fondo al giorno
    let order_index = app.order_index;
    if (order_index === undefined || order_index === null) {
      const sameDay = appointments.filter((a) => a.date === app.date && a.id !== app.id);
      const maxOrder = sameDay.reduce((max, a) => Math.max(max, a.order_index ?? 0), 0);
      order_index = maxOrder + 10;
    }
    const appToSave: Appointment = { ...app, order_index };

    const oldApp = appointments.find((a) => a.id === appToSave.id);
    let nextAppointments: Appointment[] = [];

    setAppointments((prev) => {
      const exists = prev.some((a) => a.id === appToSave.id);
      if (exists) {
        nextAppointments = prev.map((a) => (a.id === appToSave.id ? appToSave : a));
      } else {
        nextAppointments = [...prev, appToSave];
      }
      return nextAppointments;
    });
    setLastUpdateDate(new Date());

    if (isSupabaseConfigured && supabase) {
      try {
        const { error } = await supabase.from('appointments').upsert(appToSave);
        if (error && (error.code === '42703' || error.message?.includes('column'))) {
          const fallbackObj: any = { ...appToSave };
          if (error.message?.includes('is_concluded')) delete fallbackObj.is_concluded;
          if (error.message?.includes('for_gatehouse')) delete fallbackObj.for_gatehouse;
          if (error.message?.includes('gatehouse_only')) delete fallbackObj.gatehouse_only;
          if (error.message?.includes('location')) delete fallbackObj.location;
          await supabase.from('appointments').upsert(fallbackObj);
        }
      } catch (err) {
        console.warn('Errore sincronizzazione Supabase:', err);
      }
    }

    // Sincronizzazione automatica bidirezionale con Supabase Portineria
    if (appToSave.for_gatehouse || oldApp?.for_gatehouse) {
      syncDateToPortineria(appToSave.date, nextAppointments);
      if (oldApp && oldApp.date !== appToSave.date && oldApp.for_gatehouse) {
        syncDateToPortineria(oldApp.date, nextAppointments);
      }
    }
  };

  const handleToggleGatehouse = async (id: string, newState: boolean) => {
    const target = appointments.find((a) => a.id === id);
    if (!target) return;
    const updated = { ...target, for_gatehouse: newState };
    await handleSaveAppointment(updated);
  };

  const handleToggleConcluded = async (id: string, isConcluded: boolean) => {
    const target = appointments.find((a) => a.id === id);
    if (!target) return;
    const updated = { ...target, is_concluded: isConcluded };
    await handleSaveAppointment(updated);
  };

  // Drag & drop su un giorno
  const handleDropOnDay = async (targetDate: string) => {
    if (!draggedAppId) return;
    const target = appointments.find((a) => a.id === draggedAppId);
    if (!target || target.date === targetDate) return;
    const sameDay = appointments.filter((a) => a.date === targetDate);
    const maxOrder = sameDay.reduce((max, a) => Math.max(max, a.order_index ?? 0), 0);
    const updated = { ...target, date: targetDate, order_index: maxOrder + 10 };
    await handleSaveAppointment(updated);
    setDraggedAppId(null);
  };

  // Drag & drop su uno specifico appuntamento (riordino nello stesso giorno o spostamento mirato)
  const handleDropOnAppointment = async (targetAppId: string, targetDate: string) => {
    if (!draggedAppId || draggedAppId === targetAppId) return;
    const dragged = appointments.find((a) => a.id === draggedAppId);
    const target = appointments.find((a) => a.id === targetAppId);
    if (!dragged || !target) return;

    const oldDate = dragged.date;
    const dayApps = appointments
      .filter((a) => a.date === targetDate && a.id !== draggedAppId)
      .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0));

    const targetIdx = dayApps.findIndex((a) => a.id === targetAppId);
    const moved = { ...dragged, date: targetDate };
    dayApps.splice(targetIdx >= 0 ? targetIdx : dayApps.length, 0, moved);

    const reordered = dayApps.map((a, i) => ({ ...a, order_index: (i + 1) * 10 }));

    let allNextAppointments: Appointment[] = [];
    setAppointments((prev) => {
      const others = prev.filter((a) => a.date !== targetDate && a.id !== draggedAppId);
      allNextAppointments = [...others, ...reordered];
      return allNextAppointments;
    });
    setLastUpdateDate(new Date());

    if (isSupabaseConfigured && supabase) {
      for (const app of reordered) {
        try {
          await supabase.from('appointments').upsert(app);
        } catch (e) {
          console.warn(e);
        }
      }
    }

    if (dragged.for_gatehouse) {
      syncDateToPortineria(targetDate, allNextAppointments);
      if (oldDate !== targetDate) {
        syncDateToPortineria(oldDate, allNextAppointments);
      }
    }

    setDraggedAppId(null);
  };

  const handleQuickAddGatehouse = (partial: Partial<Appointment>) => {
    const sameDay = appointments.filter((a) => a.date === (partial.date || startDateStr));
    const maxOrder = sameDay.reduce((max, a) => Math.max(max, a.order_index ?? 0), 0);
    const newApp: Appointment = {
      id: partial.id || `app-${Date.now()}`,
      date: partial.date || startDateStr,
      time_label: partial.time_label || 'in giornata',
      location: partial.location || '',
      title: partial.title || '',
      side_note: partial.side_note || '',
      category: partial.category || 'standard',
      for_gatehouse: true,
      order_index: maxOrder + 10,
    };
    handleSaveAppointment(newApp);
  };

  const handleDeleteAppointment = async (id: string) => {
    const target = appointments.find((a) => a.id === id);
    const remaining = appointments.filter((a) => a.id !== id);

    setAppointments(remaining);
    setLastUpdateDate(new Date());

    if (isSupabaseConfigured && supabase) {
      await supabase.from('appointments').delete().eq('id', id);
    }

    if (target?.for_gatehouse) {
      syncDateToPortineria(target.date, remaining);
      setPortineriaArrivalMap((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    }
  };

  // CRUD Note Giornata / Ferie
  const handleSaveNote = async (note: DailyNote) => {
    setDailyNotes((prev) => {
      const exists = prev.some((n) => n.id === note.id);
      if (exists) {
        return prev.map((n) => (n.id === note.id ? note : n));
      }
      return [...prev, note];
    });
    setLastUpdateDate(new Date());

    if (isSupabaseConfigured && supabase) {
      await supabase.from('daily_notes').upsert(note);
    }
  };

  const handleDeleteNote = async (id: string) => {
    setDailyNotes((prev) => prev.filter((n) => n.id !== id));
    setLastUpdateDate(new Date());

    if (isSupabaseConfigured && supabase) {
      await supabase.from('daily_notes').delete().eq('id', id);
    }
  };

  // CRUD Contatti Anagrafica
  const handleSaveContact = async (contact: Contact) => {
    let contactToSave = { ...contact };
    const existingByName = contacts.find(
      (c) => c.name.toLowerCase().trim() === contact.name.toLowerCase().trim()
    );
    if (existingByName && existingByName.id !== contact.id) {
      contactToSave = {
        ...existingByName,
        ...contact,
        id: existingByName.id,
      };
    }

    setContacts((prev) => {
      const exists = prev.some((c) => c.id === contactToSave.id);
      if (exists) {
        return prev.map((c) => (c.id === contactToSave.id ? contactToSave : c));
      }
      return [...prev, contactToSave];
    });

    if (isSupabaseConfigured && supabase) {
      try {
        const { error } = await supabase.from('contacts').upsert(contactToSave);
        if (error && (error.code === '42703' || error.message?.includes('column') || error.message?.includes('address'))) {
          const { address, ...rest } = contactToSave;
          await supabase.from('contacts').upsert(rest);
        }
      } catch (err) {
        console.warn('Errore sincronizzazione contatto Supabase:', err);
      }
    }
  };

  const handleDeleteContact = async (id: string) => {
    setContacts((prev) => prev.filter((c) => c.id !== id));

    if (isSupabaseConfigured && supabase) {
      await supabase.from('contacts').delete().eq('id', id);
    }
  };

  const handleSyncContacts = async (): Promise<{ success: boolean; count?: number; error?: string }> => {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Database Supabase non configurato o non raggiungibile.' };
    }
    try {
      for (const c of contacts) {
        const { error } = await supabase.from('contacts').upsert(c);
        if (error) {
          if (error.code === 'PGRST205') {
            return {
              success: false,
              error: "Tabella 'contacts' non presente nel database Supabase. È necessario eseguire lo script SQL su Supabase.",
            };
          }
          if (error.code === '42703' || error.message?.includes('column') || error.message?.includes('address')) {
            const { address, ...rest } = c;
            await supabase.from('contacts').upsert(rest);
          }
        }
      }

      const { data, error: fetchErr } = await supabase.from('contacts').select('*').order('name', { ascending: true });
      if (fetchErr) {
        return { success: false, error: fetchErr.message };
      }
      if (data && data.length > 0) {
        setContacts(data);
        localStorage.setItem('agenda_contacts', JSON.stringify(data));
      }
      return { success: true, count: data?.length || contacts.length };
    } catch (e: any) {
      return { success: false, error: e?.message || 'Errore durante la sincronizzazione' };
    }
  };

  // Stampa
  const handleExecutePrint = () => {
    window.print();
  };

  // Riferimento all'header fisso e monitoraggio millimetrico della sua altezza reale
  const headerRef = useRef<HTMLElement | null>(null);
  const scrollAnimRef = useRef<number | null>(null);
  const [headerHeight, setHeaderHeight] = useState<number>(210);
  const [highlightedDay, setHighlightedDay] = useState<string | null>(null);

  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl) return;

    const updateHeaderHeight = () => {
      const rect = headerEl.getBoundingClientRect();
      if (rect.height > 0) {
        setHeaderHeight(Math.ceil(rect.height));
      }
    };

    updateHeaderHeight();

    const observer = new ResizeObserver(() => {
      updateHeaderHeight();
    });
    observer.observe(headerEl);
    window.addEventListener('resize', updateHeaderHeight);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateHeaderHeight);
    };
  }, [isMobileMode]);

  // Scorrimento fluido al millimetro con compensazione in tempo reale del bordo inferiore dell'header
  const scrollToDay = (isoDay: string) => {
    const targetEl = document.getElementById(`day-${isoDay}`);

    // Se il giorno è nascosto perché vuoto con il filtro attivo, disattiviamo il filtro e attendiamo il render
    if (!targetEl && onlyDaysWithContent) {
      setOnlyDaysWithContent(false);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const delayedEl = document.getElementById(`day-${isoDay}`);
          if (delayedEl) {
            executeScrollToElement(delayedEl, isoDay);
          }
        });
      });
      return;
    }

    if (targetEl) {
      executeScrollToElement(targetEl, isoDay);
    }
  };

  const executeScrollToElement = (element: HTMLElement, isoDay: string) => {
    if (scrollAnimRef.current !== null) {
      cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }

    // Evidenziazione visiva del giorno selezionato per 2.5 secondi
    setHighlightedDay(isoDay);
    setTimeout(() => {
      setHighlightedDay((curr) => (curr === isoDay ? null : curr));
    }, 2500);

    const startScrollY = window.scrollY;
    const duration = 280; // ms
    const startTime = performance.now();
    const gapBelowHeader = 14; // 14px esatti tra il bordo inferiore dell'header e il bordo superiore della card

    const animateScroll = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      const ease = 1 - Math.pow(1 - progress, 3); // Ease-out cubic

      const headerEl = headerRef.current;
      const currentHeaderBottom = headerEl
        ? headerEl.getBoundingClientRect().bottom
        : headerHeight;
      const desiredViewportTop = currentHeaderBottom + gapBelowHeader;

      const currentElementTop = element.getBoundingClientRect().top;
      const targetScrollY = Math.max(
        0,
        window.scrollY + currentElementTop - desiredViewportTop
      );

      if (progress < 1) {
        const nextScrollY = startScrollY + (targetScrollY - startScrollY) * ease;
        window.scrollTo(0, nextScrollY);
        scrollAnimRef.current = requestAnimationFrame(animateScroll);
      } else {
        // Posizionamento finale al pixel esatto sotto l'header
        window.scrollTo(0, Math.round(targetScrollY));
        scrollAnimRef.current = null;
      }
    };

    scrollAnimRef.current = requestAnimationFrame(animateScroll);
  };

  
  // Calcolo etichetta periodo corrente per l'header
  const periodLabel = useMemo(() => {
    const s = parseISODate(startDateStr);
    const e = parseISODate(endDateStr);
    return `${formatHeaderDate(s)} — ${formatHeaderDate(e)}`;
  }, [startDateStr, endDateStr]);

  if (isAppSuspended && !adminBypass) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-3xl p-7 shadow-2xl text-center space-y-5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Lock size={26} />
          </div>
          <div className="space-y-2">
            <div className="inline-block px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-bold uppercase tracking-wider">
              Servizio temporaneamente sospeso
            </div>
            <h1 className="text-xl font-extrabold tracking-tight text-white">
              Agenda Segreteria
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              L&apos;accesso all&apos;agenda e alla gestione arrivi è stato temporaneamente sospeso dall&apos;amministratore. Tutti i dati salvati restano al sicuro.
            </p>
          </div>

          <div className="pt-3 border-t border-slate-800/80">
            {!showAdminUnlockInput ? (
              <button
                type="button"
                onClick={() => {
                  setShowAdminUnlockInput(true);
                  setAdminUnlockError(false);
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-300 transition cursor-pointer"
              >
                Accesso Amministratore
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (adminUnlockPin.trim() === SECRET_PIN) {
                    setAdminBypass(true);
                    setShowAdminUnlockInput(false);
                    setAdminUnlockPin('');
                    setAdminUnlockError(false);
                  } else {
                    setAdminUnlockError(true);
                  }
                }}
                className="space-y-2.5"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    value={adminUnlockPin}
                    onChange={(e) => {
                      setAdminUnlockPin(e.target.value);
                      setAdminUnlockError(false);
                    }}
                    placeholder="Inserisci PIN amministratore..."
                    className="flex-1 px-3 py-2 text-xs rounded-xl bg-slate-950 border border-slate-700 text-white placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                    autoFocus
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                  >
                    Sblocca
                  </button>
                </div>
                {adminUnlockError && (
                  <p className="text-xs text-rose-400 font-semibold">PIN non corretto</p>
                )}
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (isManualViewOpen) {
    return <ProjectManualView onBackToAgenda={() => setIsManualViewOpen(false)} />;
  }

  return (
    <div className={`min-h-screen antialiased pb-[75vh] print:bg-white print:text-black print:p-0 print:pb-0 ${
      isMobileMode 
        ? 'bg-slate-900 text-slate-100' 
        : 'bg-slate-100/90 text-slate-900'
    }`}>
      {adminBypass && isAppSuspended && (
        <div className="no-print bg-amber-500 text-slate-950 px-4 py-2 text-xs font-bold flex flex-wrap items-center justify-between gap-2">
          <span>MODALITÀ ANTEPRIMA ADMIN — L&apos;app è attualmente SOSPESA per tutti gli altri utenti.</span>
          <button
            type="button"
            onClick={() => handleSetRemoteSuspension(false)}
            className="px-3 py-1 rounded-lg bg-slate-950 text-amber-300 hover:bg-slate-900 text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            Riattiva App per tutti
          </button>
        </div>
      )}
      
      {/* ======================================================== */}
      {/* 1. TOP HEADER SCURO MODERNO                               */}
      {/* ======================================================== */}
      <header ref={headerRef} className="no-print bg-slate-900 border-b border-slate-800 sticky top-0 z-40 shadow-lg text-white">
        {/* Riga Superiore: Brand, Indicatori di stato e Cambio Vista */}
        <div className="max-w-7xl mx-auto px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          
          {/* Logo & Titolo */}
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-amber-700 text-slate-950 flex items-center justify-center shadow-md font-black text-lg">
              A
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-extrabold tracking-wide text-white text-base sm:text-lg">
                  {APP_NAME} <span className="text-amber-400 font-normal">· {APP_SUBTITLE}</span>
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span> Direzione
                </span>

                {isSupabaseConfigured ? (
                  <span className="text-[11px] px-2 py-0.5 bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 rounded-md flex items-center gap-1 font-semibold" title="Sincronizzazione Cloud Supabase attiva">
                    <Wifi size={12} /> Cloud Realtime
                  </span>
                ) : (
                  <span className="text-[11px] px-2 py-0.5 bg-slate-800 text-slate-400 border border-slate-700 rounded-md flex items-center gap-1 font-medium" title="Dati salvati in locale">
                    <WifiOff size={12} /> Locale
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <Clock size={11} className="text-slate-500" /> {formatTimestamp(lastUpdateDate)}
                </p>
                {!isMobileMode && (
                  <div
                    className="hidden md:inline-flex items-center gap-1.5 text-[11px] text-slate-400 border-l border-slate-700 pl-2.5 cursor-default"
                    title={`Turni Portineria per ${activeGateShifts.giornoNome} ${startDateStr.split('-').reverse().join('/')}:\n` +
                      (activeGateShifts.mattina.length > 0 ? `☀️ Mattina: ${activeGateShifts.mattina.map(p => `${p.nome} (${p.orario})`).join(', ')}\n` : '') +
                      (activeGateShifts.cavallo.length > 0 ? `🌿 Cavallo: ${activeGateShifts.cavallo.map(p => `${p.nome} (${p.orario})`).join(', ')}\n` : '') +
                      (activeGateShifts.pomeriggio.length > 0 ? `🌇 Pomeriggio: ${activeGateShifts.pomeriggio.map(p => `${p.nome} (${p.orario})`).join(', ')}\n` : '') +
                      (activeGateShifts.notte.length > 0 ? `🌙 Notte: ${activeGateShifts.notte.map(p => `${p.nome} (${p.orario})`).join(', ')}\n` : '') +
                      (activeGateShifts.assentiSpeciali.length > 0 ? `🏖️ Assenti: ${activeGateShifts.assentiSpeciali.map(p => `${p.nome} (${p.note})`).join(', ')}\n` : '') +
                      (activeGateShifts.isReale ? '✓ Sincronizzato da Cloud Portineria' : 'ℹ️ Stima da rotazione teorica')
                    }
                  >
                    <ShieldCheck size={13} className="text-emerald-400 shrink-0" />
                    <span className="text-slate-300 font-semibold">
                      Portineria ({activeGateShifts.giornoNome.slice(0, 3)} {startDateStr.split('-').slice(1).reverse().join('/')}):
                    </span>
                    {activeGateShifts.mattina.length > 0 && (
                      <span className="text-amber-300 font-semibold">
                        ☀️ {activeGateShifts.mattina.map((p) => p.nome).join(', ')}
                      </span>
                    )}
                    {activeGateShifts.cavallo.length > 0 && (
                      <span className="text-emerald-300 font-semibold">
                        · 🌿 {activeGateShifts.cavallo.map((p) => p.nome).join(', ')}
                      </span>
                    )}
                    {activeGateShifts.pomeriggio.length > 0 && (
                      <span className="text-sky-300 font-semibold">
                        · 🌇 {activeGateShifts.pomeriggio.map((p) => p.nome).join(', ')}
                      </span>
                    )}
                    {activeGateShifts.notte.length > 0 && (
                      <span className="text-purple-300 font-semibold">
                        · 🌙 {activeGateShifts.notte.map((p) => p.nome).join(', ')}
                      </span>
                    )}
                    {activeGateShifts.isReale && (
                      <span className="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-1.5 py-0.2 rounded font-bold">
                        Cloud
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* SU MOBILE: Lucchetto Area Segreteria per emergenze (PIN 1967) */}
          {isMobileMode && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => setIsOrdersModalOpen(true)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 text-amber-200 bg-slate-800 hover:bg-slate-700 border border-amber-500/40 shadow-xs transition cursor-pointer whitespace-nowrap"
                title="Ordini e pacchi in arrivo a Palazzo"
              >
                <Package size={13} className="text-amber-400 shrink-0" />
                <span>Ordini</span>
                {incomingOrders.filter((o) => o.status !== 'CONSEGNATO').length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-amber-500 text-slate-950">
                    {incomingOrders.filter((o) => o.status !== 'CONSEGNATO').length}
                  </span>
                )}
              </button>

              <button
                onClick={() => setIsManualViewOpen(true)}
                className="px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 shadow-xs transition cursor-pointer"
                title="Dossier Funzionale per la Proprietà"
              >
                <BookOpen size={13} className="text-amber-400" /> Dossier
              </button>

              {!isAdminUnlocked ? (
                <button
                  onClick={() => setIsPinModalOpen(true)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 text-amber-300 bg-slate-950 hover:bg-slate-800 border border-amber-500/40 shadow-xs transition cursor-pointer"
                  title="Sblocca inserimento appuntamenti di emergenza tramite PIN"
                >
                  <Lock size={13} className="text-amber-400" /> Area Segreteria
                </button>
              ) : (
                <>
                  <button
                    onClick={() => {
                      setEditingAppointment(null);
                      setModalDefaultDate(toISODate(new Date()));
                      setIsAppModalOpen(true);
                    }}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md transition cursor-pointer"
                  >
                    <Plus size={14} /> Nuovo Impegno
                  </button>
                  <button
                    onClick={() => {
                      setEditingNote(null);
                      setModalDefaultDate(toISODate(new Date()));
                      setIsNoteModalOpen(true);
                    }}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-400 border border-slate-700 font-semibold text-xs transition cursor-pointer"
                  >
                    <UserPlus size={14} /> Ferie
                  </button>
                  <a
                    href={getPortineriaUrlForDate(toISODate(new Date()), true)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-semibold text-xs transition cursor-pointer"
                    title="Apri app Turni Portineria"
                  >
                    <ShieldCheck size={13} className="text-emerald-400" /> Turni
                    <ExternalLink size={11} className="text-slate-400" />
                  </a>
                  <button
                    onClick={handleLockAdmin}
                    className="px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 bg-amber-500 text-slate-950 hover:bg-amber-400 font-black shadow-md transition cursor-pointer"
                    title="Blocca modifiche e torna in sola lettura"
                  >
                    <Unlock size={13} /> Blocca
                  </button>
                </>
              )}
            </div>
          )}

          {/* SU DESKTOP: Azioni Rapide Barra Superiore SEMPRE ATTIVE */}
          {!isMobileMode && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => setIsContactsModalOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                title="Apri Rubrica Anagrafica"
              >
                <BookUser size={14} className="text-blue-400" /> Anagrafica ({contacts.length})
              </button>

              <button
                onClick={() => setIsGatehouseModalOpen(true)}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
                title="Apri e stampa Foglio Portineria A4 per gli accessi del giorno"
              >
                <ShieldCheck size={14} /> Foglio Portineria
              </button>

              <button
                onClick={() => setIsOrdersModalOpen(true)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-200 border border-amber-500/40 font-bold text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
                title="Dashboard In Arrivo a Palazzo · Ordini & Pacchi Aziendali"
              >
                <Package size={14} className="text-amber-400 shrink-0" />
                <span>Ordini &amp; Arrivi</span>
                {incomingOrders.filter((o) => o.status !== 'CONSEGNATO').length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-amber-500 text-slate-950">
                    {incomingOrders.filter((o) => o.status !== 'CONSEGNATO').length}
                  </span>
                )}
              </button>

              <a
                href={getPortineriaUrlForDate(startDateStr)}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-bold text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer"
                title={`Apri l'app Turni Portineria sincronizzata sulla data ${startDateStr}`}
              >
                <ShieldCheck size={14} className="text-emerald-400" />
                <span>Turni Portineria</span>
                <ExternalLink size={12} className="text-slate-400" />
              </a>

              <button
                onClick={() => setIsShareModalOpen(true)}
                className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-500 hover:to-amber-600 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer"
                title="Condivisione serale con PDF per Mail, WhatsApp e SMS"
              >
                <Share2 size={14} /> Condividi Sera
              </button>

              <button
                onClick={handleExecutePrint}
                className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-white text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer"
                title="Stampa diretta del periodo selezionato (A4 Montserrat)"
              >
                <Printer size={14} /> Stampa A4
              </button>

              <button
                onClick={() => setIsManualViewOpen(true)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-bold text-xs flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
                title="Dossier di Presentazione Funzionale & Sostenibilità Economica per la Proprietà"
              >
                <BookOpen size={14} className="text-amber-400" />
                <span>Dossier Progetto</span>
              </button>
            </div>
          )}

        </div>

        {/* ======================================================== */}
        {/* SU MOBILE: BARRA PORTIERI IN SERVIZIO OGGI (IN TEMPO REALE) */}
        {/* ======================================================== */}
        {isMobileMode && (
          <div className="bg-slate-950/95 border-t border-slate-800/90 px-3.5 py-2">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <div className="flex items-center gap-1.5 font-bold text-slate-200">
                <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                <span>
                  Portineria Oggi ({todayGateShifts.giornoNome.slice(0, 3)} {todayIso.split('-').slice(1).reverse().join('/')}):
                </span>
                {todayGateShifts.isReale && (
                  <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-1 py-0.2 rounded font-bold">
                    Live
                  </span>
                )}
              </div>
              <a
                href={getPortineriaUrlForDate(todayIso, true)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-amber-400 hover:text-amber-300 font-semibold flex items-center gap-1 shrink-0"
                title="Apri la vista mobile pulita dei turni portineria"
              >
                <span>Turni</span>
                <ExternalLink size={10} />
              </a>
            </div>

            {/* Chips orizzontali dei turni con indicatore in tempo reale di chi è in servizio ADESSO */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              {todayGateShifts.mattina.map((p) => {
                const active = isShiftActiveNow(p.orario);
                return (
                  <div
                    key={`m-${p.nome}`}
                    className={`shrink-0 px-2 py-1 rounded-lg text-xs flex items-center gap-1.5 border transition ${
                      active
                        ? 'bg-amber-500/20 text-amber-200 border-amber-400/50 shadow-xs ring-1 ring-amber-400/30 font-bold'
                        : 'bg-slate-800/80 text-slate-300 border-slate-700/80 font-medium'
                    }`}
                  >
                    {active ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" title="In servizio ORA" />
                    ) : (
                      <span className="text-[11px]">☀️</span>
                    )}
                    <span>{p.nome}</span>
                    <span className="text-[10px] text-slate-400 font-normal">({p.orario ? p.orario.replace(/\s+/g, '') : 'Mattina'})</span>
                  </div>
                );
              })}

              {todayGateShifts.cavallo.map((p) => {
                const active = isShiftActiveNow(p.orario);
                return (
                  <div
                    key={`c-${p.nome}`}
                    className={`shrink-0 px-2 py-1 rounded-lg text-xs flex items-center gap-1.5 border transition ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50 shadow-xs ring-1 ring-emerald-400/30 font-bold'
                        : 'bg-slate-800/80 text-slate-300 border-slate-700/80 font-medium'
                    }`}
                  >
                    {active ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" title="In servizio ORA" />
                    ) : (
                      <span className="text-[11px]">🌿</span>
                    )}
                    <span>{p.nome}</span>
                    <span className="text-[10px] text-slate-400 font-normal">({p.orario ? p.orario.replace(/\s+/g, '') : 'Cavallo'})</span>
                  </div>
                );
              })}

              {todayGateShifts.pomeriggio.map((p) => {
                const active = isShiftActiveNow(p.orario);
                return (
                  <div
                    key={`p-${p.nome}`}
                    className={`shrink-0 px-2 py-1 rounded-lg text-xs flex items-center gap-1.5 border transition ${
                      active
                        ? 'bg-sky-500/20 text-sky-200 border-sky-400/50 shadow-xs ring-1 ring-sky-400/30 font-bold'
                        : 'bg-slate-800/80 text-slate-300 border-slate-700/80 font-medium'
                    }`}
                  >
                    {active ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" title="In servizio ORA" />
                    ) : (
                      <span className="text-[11px]">🌇</span>
                    )}
                    <span>{p.nome}</span>
                    <span className="text-[10px] text-slate-400 font-normal">({p.orario ? p.orario.replace(/\s+/g, '') : 'Pomeriggio'})</span>
                  </div>
                );
              })}

              {todayGateShifts.notte.map((p) => {
                const active = isShiftActiveNow(p.orario);
                return (
                  <div
                    key={`n-${p.nome}`}
                    className={`shrink-0 px-2 py-1 rounded-lg text-xs flex items-center gap-1.5 border transition ${
                      active
                        ? 'bg-purple-500/20 text-purple-200 border-purple-400/50 shadow-xs ring-1 ring-purple-400/30 font-bold'
                        : 'bg-slate-800/80 text-slate-300 border-slate-700/80 font-medium'
                    }`}
                  >
                    {active ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" title="In servizio ORA" />
                    ) : (
                      <span className="text-[11px]">🌙</span>
                    )}
                    <span>{p.nome}</span>
                    <span className="text-[10px] text-slate-400 font-normal">({p.orario ? p.orario.replace(/\s+/g, '') : 'Notte'})</span>
                  </div>
                );
              })}

              {todayGateShifts.mattina.length === 0 &&
                todayGateShifts.cavallo.length === 0 &&
                todayGateShifts.pomeriggio.length === 0 &&
                todayGateShifts.notte.length === 0 && (
                  <span className="text-xs text-slate-400 italic">Nessun portiere registrato in servizio per oggi</span>
                )}
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* RIGA INFERIORE (SOLO DESKTOP): SELETTORE DATE E FILTRI   */}
        {/* ======================================================== */}
        {!isMobileMode && (
          <div className="bg-slate-950 border-t border-slate-800/80 px-4 py-2.5">
            <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
              
              {/* SELETTORE DATE AD ALTO CONTRASTO "DA ... A ..." CON PULSANTE FINE AGENDA */}
              <div className="flex items-center gap-2 bg-white text-slate-900 px-3 py-1.5 rounded-xl border-2 border-amber-500 shadow-sm flex-wrap">
                <CalendarIcon size={16} className="text-amber-600 shrink-0" />

                <button
                  type="button"
                  onClick={handlePrevRange}
                  className="p-1 rounded-lg text-slate-700 hover:text-black hover:bg-slate-100 transition cursor-pointer font-bold"
                  title="Periodo precedente"
                >
                  <ChevronLeft size={16} />
                </button>
                
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-700">Da:</span>
                  <input
                    type="date"
                    value={startDateStr}
                    onChange={(e) => {
                      setStartDateStr(e.target.value);
                      if (e.target.value > endDateStr) setEndDateStr(e.target.value);
                    }}
                    className="bg-slate-100 text-slate-950 border border-slate-300 text-xs font-bold px-2 py-1 rounded-lg focus:ring-2 focus:ring-amber-500 cursor-pointer"
                    title="Data inizio visualizzazione"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-700">A:</span>
                  <input
                    type="date"
                    value={endDateStr}
                    min={startDateStr}
                    onChange={(e) => setEndDateStr(e.target.value)}
                    className="bg-slate-100 text-slate-950 border border-slate-300 text-xs font-bold px-2 py-1 rounded-lg focus:ring-2 focus:ring-amber-500 cursor-pointer"
                    title="Data fine visualizzazione"
                  />
                </div>

                <div className="h-4 w-px bg-slate-300 mx-1 hidden sm:block" />

                {/* Scorciatoie Rapide */}
                <div className="flex items-center gap-1 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      const today = toISODate(new Date());
                      setStartDateStr(today);
                      setEndDateStr(today);
                    }}
                    className="px-2 py-0.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 transition cursor-pointer"
                  >
                    Oggi
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const s = parseISODate(startDateStr);
                      const e = new Date(s);
                      e.setDate(e.getDate() + 13);
                      setEndDateStr(toISODate(e));
                    }}
                    className="px-2 py-0.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 transition cursor-pointer"
                  >
                    +14 Giorni
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const s = parseISODate(startDateStr);
                      const e = new Date(s);
                      e.setDate(e.getDate() + 30);
                      setEndDateStr(toISODate(e));
                    }}
                    className="px-2 py-0.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 transition cursor-pointer"
                  >
                    +1 Mese
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEndDateStr(latestAppointmentDate);
                    }}
                    className="px-2.5 py-0.5 rounded-lg text-xs font-black bg-amber-500 text-slate-950 hover:bg-amber-400 transition cursor-pointer shadow-xs flex items-center gap-1"
                    title={`Imposta data fine fino all'ultimo appuntamento inserito (${latestAppointmentDate})`}
                  >
                    <span>Fine Agenda</span>
                    <span className="text-[10px] opacity-80">({latestAppointmentDate.split('-').slice(1).reverse().join('/')})</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleNextRange}
                    className="p-1 rounded-lg text-slate-700 hover:text-black hover:bg-slate-100 transition cursor-pointer font-bold"
                    title="Periodo successivo"
                  >
                    <ChevronRight size={16} />
                  </button>

                  <span className="hidden xl:inline text-xs font-semibold text-slate-500 ml-1">
                    ({periodLabel})
                  </span>
                </div>
              </div>

              {/* FILTRI DI VISUALIZZAZIONE */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setOnlyDaysWithContent(!onlyDaysWithContent)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition cursor-pointer ${
                    onlyDaysWithContent
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-xs'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                  title="Se attivo, mostra e stampa solo le giornate che hanno appuntamenti o ferie"
                >
                  <Filter size={13} />
                  {onlyDaysWithContent ? 'Solo giorni con impegni (Attivo)' : 'Tutti i giorni'}
                </button>

                <button
                  onClick={() => setShowConcluded(!showConcluded)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition cursor-pointer ${
                    showConcluded
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-xs'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                  title="Mostra gli appuntamenti conclusi/depubblicati"
                >
                  <Archive size={13} />
                  Conclusi ({concludedCount})
                </button>

                {gatehouseOnlyCount > 0 && (
                  <button
                    onClick={() => setShowGatehouseOnly(!showGatehouseOnly)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition cursor-pointer ${
                      showGatehouseOnly
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-xs ring-1 ring-amber-400/30'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                    }`}
                    title="Mostra o nascondi le voci registrate ad uso esclusivo del foglio portineria"
                  >
                    <ShieldCheck size={13} className="text-emerald-400" />
                    Solo Portineria ({gatehouseOnlyCount})
                  </button>
                )}
              </div>

              {/* Ricerca Rapida stile Word (Trova + Frecce Su/Giù) */}
              <div className="relative flex-1 max-w-md min-w-[260px] flex items-center rounded-xl border border-slate-700 bg-slate-950 focus-within:ring-2 focus-within:ring-amber-500 transition">
                <Search size={14} className="ml-3 text-slate-400 shrink-0" />
                <input
                  type="text"
                  placeholder="Cerca nome, ditta o impegno (Invio = succ.)..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      jumpToSearchMatch(e.shiftKey ? activeSearchIdx - 1 : activeSearchIdx + 1);
                    } else if (e.key === 'Escape') {
                      setSearchQuery('');
                    }
                  }}
                  className="w-full pl-2 pr-2 py-1.5 text-xs bg-transparent text-slate-200 placeholder-slate-500 focus:outline-hidden"
                />
                {searchQuery.trim().length > 0 && (
                  <div className="flex items-center gap-0.5 pr-1.5 shrink-0">
                    <span className="text-[11px] font-mono font-semibold text-amber-300 px-1.5 whitespace-nowrap">
                      {searchMatches.length > 0 ? `${Math.min(activeSearchIdx + 1, searchMatches.length)}/${searchMatches.length}` : '0'}
                    </span>
                    <button
                      type="button"
                      onClick={() => jumpToSearchMatch(activeSearchIdx - 1)}
                      disabled={searchMatches.length === 0}
                      className="p-1 rounded-md text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-30 cursor-pointer"
                      title="Risultato precedente (Shift+Invio)"
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => jumpToSearchMatch(activeSearchIdx + 1)}
                      disabled={searchMatches.length === 0}
                      className="p-1 rounded-md text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-30 cursor-pointer"
                      title="Risultato successivo (Invio)"
                    >
                      <ChevronDown size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="p-1 rounded-md text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                      title="Cancella ricerca (Esc)"
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}
              </div>

              {/* Pulsanti per aggiunta appuntamenti (SEMPRE ATTIVI SU DESKTOP) */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setEditingAppointment(null);
                    setModalDefaultDate(startDateStr);
                    setIsAppModalOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md transition cursor-pointer"
                >
                  <Plus size={15} /> Nuovo Appuntamento
                </button>

                <button
                  onClick={() => {
                    setEditingNote(null);
                    setModalDefaultDate(startDateStr);
                    setIsNoteModalOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-400 border border-slate-700 font-semibold text-xs transition cursor-pointer"
                >
                  <UserPlus size={15} /> Ferie / Assenza
                </button>
              </div>

            </div>

            {/* STRISCIA RAPIDA GIORNI CON APPUNTAMENTI EVIDENZIATI */}
            <div className="max-w-7xl mx-auto mt-2 pt-2 border-t border-slate-800/60 flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider shrink-0 mr-1">
                Impegni periodo:
              </span>
              {visibleDays.map((isoDay) => {
                const count = appsCountByDate.get(isoDay) || 0;
                const hasNotes = dailyNotes.some((n) => isoDay >= n.start_date && isoDay <= n.end_date);
                const { dayName, dateStr } = formatDayTitle(isoDay);
                const dayAbbr = dayName.slice(0, 3);
                const dayNum = dateStr.split(' ')[0];
                const isSelected = isoDay === startDateStr;

                return (
                  <button
                    key={isoDay}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => scrollToDay(isoDay)}
                    className={`px-2 py-1 rounded-lg border text-center shrink-0 transition cursor-pointer flex items-center gap-1 ${
                      count > 0 || hasNotes
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 font-bold'
                        : 'bg-slate-900 border-slate-800 text-slate-500 hover:text-slate-300'
                    } ${isSelected || highlightedDay === isoDay ? 'ring-2 ring-amber-400 bg-amber-500/25' : ''}`}
                    title={`${dayName} ${dateStr}: ${count} appuntamenti`}
                  >
                    <span>{dayAbbr} {dayNum}</span>
                    {count > 0 && (
                      <span className="px-1 rounded-full text-[10px] font-black bg-amber-500 text-slate-950">
                        {count}
                      </span>
                    )}
                    {hasNotes && (
                      <span className="w-1.5 h-1.5 rounded-full bg-sky-400"></span>
                    )}
                  </button>
                );
              })}
            </div>

          </div>
        )}
      </header>

      {/* ======================================================== */}
      {/* 2. CONTENITORE PRINCIPALE: FOGLIO AGENDA                  */}
      {/* ======================================================== */}
      <main className="max-w-5xl mx-auto mt-6 px-4 print:max-w-none print:m-0 print:p-0">
        
        {/* FOGLIO BIANCO PERFETTO SIA A SCHERMO CHE IN STAMPA A4 */}
        <div className="print-page-container bg-white text-slate-900 rounded-2xl shadow-xl border border-slate-200 p-6 sm:p-9 print:shadow-none print:border-none print:p-0 print:rounded-none">
          
          {/* INTESTAZIONE IDENTICA AL DOCUMENTO CARTACEO */}
          <div className="border-b-2 border-slate-900 pb-3 mb-5">
            <div className="flex justify-between items-start text-sm sm:text-base font-semibold">
              {/* Sinistra: Data odierna fissa in rosso */}
              <div className="text-red-700 font-bold tracking-tight text-base sm:text-lg">
                {formatHeaderDate(new Date())}
              </div>
              {/* Destra: Aggiornamento con timestamp in font Montserrat */}
              <div className="text-slate-600 font-medium text-xs sm:text-sm tracking-tight">
                {formatTimestamp(lastUpdateDate)}
              </div>
            </div>
            
            {/* Titolo Centrato AGENDA */}
            <h2 className="text-center font-black text-2xl sm:text-4xl text-slate-950 tracking-wider mt-1">
              {APP_NAME}
            </h2>
          </div>

          {/* SU MOBILE (Sia Sola Lettura che Sbloccata): Controllo rapido Giorni Precedenti */}
          {isMobileMode && (
            <div className="no-print mb-3 flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setShowMobilePastDays((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition cursor-pointer whitespace-nowrap ${
                  showMobilePastDays
                    ? 'bg-slate-900 text-amber-300 border-slate-800 shadow-xs'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300'
                }`}
              >
                <ChevronLeft size={14} className={showMobilePastDays ? 'rotate-90 transition-transform' : ''} />
                <span>
                  {showMobilePastDays
                    ? 'Nascondi giorni precedenti'
                    : `Giorni precedenti${pastBusyDaysCount > 0 ? ` (${pastBusyDaysCount})` : ''}`}
                </span>
              </button>

              {showMobilePastDays && (
                <div className="flex items-center gap-1.5">
                  {concludedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowConcluded((v) => !v)}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1 border transition cursor-pointer whitespace-nowrap ${
                        showConcluded
                          ? 'bg-amber-100 text-amber-900 border-amber-300'
                          : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <Archive size={12} />
                      <span>Conclusi ({concludedCount})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => scrollToDay(todayIso)}
                    className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 transition cursor-pointer whitespace-nowrap shadow-xs"
                  >
                    Vai a Oggi
                  </button>
                </div>
              )}
            </div>
          )}

          {/* LISTA GIORNI E APPUNTAMENTI (CON FILTRO GIORNI VUOTI E DRAG & DROP) */}
          <div className="space-y-3.5 print:space-y-2">
            {displayDays.map((isoDay, index) => {
              const { dayName, dateStr, isWeekend } = formatDayTitle(isoDay);
              
              // Alternanza sfondo: pari bianco, dispari grigio chiaro morbido
              const isEven = index % 2 === 0;
              const zebraClass = isEven 
                ? 'bg-white border-slate-200/90 print-zebra-even' 
                : 'bg-slate-50/90 border-slate-200 print-zebra-odd';

              // Filtra appuntamenti del giorno (e ordina per order_index) — in modalità Trova stile Word lascia visibili tutti gli impegni evidenziando i risultati
              const dayApps = appointments
                .filter((a) => {
                  const matchesDate = a.date === isoDay;
                  if (!matchesDate) return false;
                  if (!showConcluded && a.is_concluded) return false;
                  if (!showGatehouseOnly && a.gatehouse_only) return false;
                  return true;
                })
                .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0));

              // Filtra note / ferie che coprono questa data
              const dayNotes = dailyNotes.filter(
                (n) => isoDay >= n.start_date && isoDay <= n.end_date
              );

              return (
                <div
                  key={isoDay}
                  id={`day-${isoDay}`}
                  style={{ scrollMarginTop: `${headerHeight + 14}px` }}
                  onDragOver={(e) => {
                    if (!canEdit || isMobileMode) return;
                    e.preventDefault();
                    setDragOverDay(isoDay);
                  }}
                  onDragLeave={() => setDragOverDay(null)}
                  onDrop={(e) => {
                    if (!canEdit || isMobileMode) return;
                    e.preventDefault();
                    handleDropOnDay(isoDay);
                    setDragOverDay(null);
                  }}
                  className={`day-block group rounded-xl p-3 sm:p-4 border transition-all duration-300 ${zebraClass} ${
                    highlightedDay === isoDay ? 'ring-3 ring-amber-400 bg-amber-50/80 shadow-lg' : ''
                  } ${
                    dragOverDay === isoDay ? 'ring-3 ring-blue-500 bg-blue-50/70 shadow-md' : ''
                  }`}
                >
                  {/* INTESTAZIONE GIORNO CON TESTI GRANDI E BEN LEGGIBILI (FONT MONTSERRAT) */}
                  <div className="flex items-center justify-between pb-1">
                    <div className="flex items-baseline gap-3 sm:gap-6 min-w-0">
                      <span
                        className={`text-base sm:text-xl font-bold tracking-tight min-w-[100px] sm:min-w-[130px] whitespace-nowrap ${
                          isWeekend ? 'text-rose-800 print-weekend' : 'text-slate-950'
                        }`}
                      >
                        {dayName}
                      </span>
                      <span
                        className={`text-base sm:text-xl font-bold tracking-tight whitespace-nowrap ${
                          isWeekend ? 'text-rose-800 print-weekend' : 'text-slate-950'
                        }`}
                      >
                        {dateStr}
                      </span>
                      {isMobileMode && showMobilePastDays && isoDay === todayIso && (
                        <span className="no-print px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 whitespace-nowrap shrink-0">
                          Oggi
                        </span>
                      )}
                      {isMobileMode && showMobilePastDays && isoDay < todayIso && (
                        <span className="no-print px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-200 text-slate-600 whitespace-nowrap shrink-0">
                          Passato
                        </span>
                      )}
                    </div>

                    {/* Bottone rapido aggiunta su giorno */}
                    {canEdit && (
                      <button
                        onClick={() => {
                          setEditingAppointment(null);
                          setModalDefaultDate(isoDay);
                          setIsAppModalOpen(true);
                        }}
                        className={`no-print transition p-1 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg text-xs flex items-center gap-1 font-semibold cursor-pointer ${
                          isMobileMode ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                        title="Aggiungi appuntamento in fondo a questa data"
                      >
                        <Plus size={14} /> Aggiungi
                      </button>
                    )}
                  </div>

                  {/* NOTE GIORNATA / FERIE / ASSENZE (AZZURRO CHIARO) */}
                  {dayNotes.length > 0 && (
                    <div className="mt-1 mb-2 space-y-1">
                      {dayNotes.map((note) => (
                        <div
                          key={note.id}
                          className="flex items-center justify-between group/note pl-0 sm:pl-[130px]"
                        >
                          <div
                            onClick={() => {
                              if (canEdit) {
                                setEditingNote(note);
                                setIsNoteModalOpen(true);
                              }
                            }}
                            className={`text-sky-600 print-sky font-medium text-sm sm:text-base flex items-center gap-1.5 ${
                              canEdit ? 'cursor-pointer hover:underline' : ''
                            }`}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-sky-500 inline-block shrink-0" />
                            {note.note_text}
                          </div>
                          {canEdit && (
                            <div className={`no-print transition flex gap-1 ${isMobileMode ? 'opacity-100' : 'opacity-0 group-hover/note:opacity-100'}`}>
                              <button
                                onClick={() => {
                                  setEditingNote(note);
                                  setIsNoteModalOpen(true);
                                }}
                                className="p-1 text-slate-400 hover:text-blue-600 rounded cursor-pointer"
                              >
                                <Edit2 size={13} />
                              </button>
                              <button
                                onClick={() => handleDeleteNote(note.id)}
                                className="p-1 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* ======================================================== */}
                  {/* APPUNTAMENTI DELLA GIORNATA                              */}
                  {/* ======================================================== */}
                  {dayApps.length > 0 ? (
                    <div className="space-y-1.5 mt-1">
                      {dayApps.map((app) => (
                        isMobileMode ? (
                          /* ==================================================== */
                          /* LAYOUT MOBILE COMPATTO, ELEGANTE E SENZA NOMI TAGLIATI */
                          /* ==================================================== */
                          <div
                            key={app.id}
                            className={`p-2.5 rounded-xl border mb-2 transition ${
                              app.is_concluded ? 'opacity-60 bg-slate-100' : 'bg-white'
                            } border-slate-200 shadow-2xs`}
                          >
                            {/* Riga Superiore Mobile: Orario + Referente + Micro-Pulsanti Calendario */}
                            <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-100">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-bold text-slate-900 flex items-center gap-1">
                                  <Clock size={11} className="text-slate-400" />
                                  {app.time_label}
                                </span>
                                {app.referent && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-slate-200 text-slate-800">
                                    {app.referent}
                                  </span>
                                )}
                                {app.location && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                                    {app.location}
                                  </span>
                                )}
                              </div>

                              {/* Micro-Pulsanti per Google Calendar e Apple Calendar (.ics) + Gestione Emergenza se sbloccato */}
                              <div className="flex items-center gap-1 shrink-0">
                                {isAdminUnlocked && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingAppointment(app);
                                        setIsAppModalOpen(true);
                                      }}
                                      className="px-2 py-0.5 rounded-md bg-blue-600 text-white hover:bg-blue-500 text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                      title="Modifica appuntamento"
                                    >
                                      <Edit2 size={11} /> Modifica
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteAppointment(app.id)}
                                      className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                      title="Elimina"
                                    >
                                      <Trash2 size={11} />
                                    </button>
                                  </>
                                )}
                                <a
                                  href={getGoogleCalendarUrl(app)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 text-[10px] font-bold flex items-center gap-0.5"
                                  title="Aggiungi a Google Calendar"
                                >
                                  <CalendarPlus size={11} /> Google
                                </a>
                                <button
                                  type="button"
                                  onClick={() => downloadICS(app)}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 hover:bg-slate-200 text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  title="Scarica iCal / Apple"
                                >
                                  <CalendarIcon size={11} /> iCal
                                </button>
                              </div>
                            </div>

                            {/* Riga Inferiore Mobile: Titolo ed eventuale Nota */}
                            <div className="pt-1.5 text-xs font-semibold leading-relaxed">
                              {app.category === 'internal_red' ? (
                                <span className="text-red-700 font-bold inline-flex items-center gap-1.5">
                                  <InSedeIcon size={13} className="text-red-600" />
                                  <span>{app.title}</span>
                                </span>
                              ) : app.category === 'external_yellow' ? (
                                <span className="bg-amber-200 text-amber-950 px-1.5 py-0.5 rounded font-bold inline-flex items-center gap-1.5">
                                  <UscitaIcon size={13} className="text-amber-950" />
                                  <span>{app.title}</span>
                                </span>
                              ) : (
                                <span className="text-slate-900">{app.title}</span>
                              )}
                              {app.side_note && (
                                <span className="text-slate-600 font-medium ml-1.5 italic text-xs">
                                  {app.side_note}
                                </span>
                              )}
                              {(app.gatehouse_only || app.for_gatehouse) && (
                                <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                                  {app.gatehouse_only && (
                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                                      <ShieldCheck size={9} className="text-emerald-700" /> Solo Portineria
                                    </span>
                                  )}
                                  {app.for_gatehouse && (() => {
                                    const arrival = portineriaArrivalMap.get(app.id);
                                    if (arrival?.arrivato) {
                                      return (
                                        <span 
                                          className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                                          title={arrival.operatoreArrivo ? `Registrato da ${arrival.operatoreArrivo}` : 'Arrivato al varco'}
                                        >
                                          <CheckCircle2 size={10} className="text-emerald-700 shrink-0" />
                                          <span>Arrivato ore {arrival.oraArrivo || '--:--'}{arrival.scalaArrivo ? ` · ${arrival.scalaArrivo}` : ''}</span>
                                        </span>
                                      );
                                    }
                                    if (arrival?.nonArrivato || isEndOfDayPassed(app.date)) {
                                      return (
                                        <span 
                                          className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-700 border border-slate-300 inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                                          title="Chiuso a fine giornata: ospite non arrivato"
                                        >
                                          <XCircle size={10} className="text-slate-500 shrink-0" />
                                          <span>Non arrivato</span>
                                        </span>
                                      );
                                    }
                                    return (
                                      <span 
                                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                                        title="Inviato alla portineria · In attesa di arrivo"
                                      >
                                        <ShieldCheck size={10} className="text-amber-600 shrink-0" />
                                        <span>In attesa in portineria</span>
                                      </span>
                                    );
                                  })()}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          /* ==================================================== */
                          /* LAYOUT DESKTOP CON DRAG & DROP E AZIONI IMMEDIATE     */
                          /* ==================================================== */
                          <div
                            key={app.id}
                            id={`app-${app.id}`}
                            style={{ scrollMarginTop: `${headerHeight + 24}px` }}
                            draggable={true}
                            onDragStart={(e) => {
                              setDraggedAppId(app.id);
                              e.dataTransfer.setData('text/plain', app.id);
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              handleDropOnAppointment(app.id, isoDay);
                              setDragOverDay(null);
                            }}
                            className={`appointment-row group/app flex flex-wrap sm:flex-nowrap items-baseline justify-between gap-x-4 py-1 hover:bg-white/95 rounded-lg transition px-2 ${
                              app.is_concluded ? 'opacity-50 line-through bg-slate-100/60' : ''
                            } ${draggedAppId === app.id ? 'opacity-30 border border-dashed border-blue-400' : ''} ${
                              activeSearchMatchId === app.id ? 'ring-2 ring-amber-500 bg-amber-50/90 shadow-sm' : ''
                            }`}
                          >
                            {/* Drag Handle + Orario + Sigla + Descrizione */}
                            <div className="flex flex-wrap sm:flex-nowrap items-baseline gap-x-2 sm:gap-x-4 min-w-0 flex-1">
                              
                              {/* Grip Icon per Drag & Drop Desktop */}
                              <span 
                                className="no-print opacity-0 group-hover/app:opacity-100 text-slate-300 hover:text-slate-600 cursor-grab shrink-0 self-center"
                                title="Trascina per riordinare o spostare di giorno"
                              >
                                <GripVertical size={13} />
                              </span>

                              {/* Orario / Fascia */}
                              <span className="text-base sm:text-lg font-medium text-slate-900 min-w-[95px] sm:min-w-[110px] shrink-0 flex items-center gap-1">
                                <Clock size={13} className="text-slate-400 shrink-0 inline print:hidden" />
                                {app.time_label}
                              </span>

                              {/* Sigla / Referente Ufficio in badge elegante */}
                              <span className="text-base sm:text-lg font-semibold text-slate-800 min-w-[50px] sm:min-w-[65px] shrink-0">
                                {app.referent ? (
                                  <span className="px-1.5 py-0.5 rounded-md text-xs font-bold bg-slate-200/70 text-slate-800 border border-slate-300">
                                    {highlightSearchText(app.referent, activeSearchMatchId === app.id)}
                                  </span>
                                ) : ''}
                              </span>

                              {/* Descrizione / Titolo con codifica cromatica + Badge Portineria sotto */}
                              <div className="min-w-0 flex-1">
                                <div>
                                  {app.category === 'internal_red' ? (
                                    <span className="text-base sm:text-lg font-bold text-red-600 print-red inline-flex items-baseline gap-1.5">
                                      <InSedeIcon size={16} className="text-red-500 self-center shrink-0" />
                                      <span>{highlightSearchText(app.title, activeSearchMatchId === app.id)}</span>
                                    </span>
                                  ) : app.category === 'external_yellow' ? (
                                    <span className="text-base sm:text-lg font-bold bg-amber-200 text-amber-950 px-2 py-0.5 rounded-xs print-yellow inline-flex items-center gap-1.5">
                                      <UscitaIcon size={15} className="text-amber-950 self-center shrink-0" />
                                      <span>{highlightSearchText(app.title, activeSearchMatchId === app.id)}</span>
                                    </span>
                                  ) : (
                                    <span className="text-base sm:text-lg font-medium text-slate-900">
                                      {highlightSearchText(app.title, activeSearchMatchId === app.id)}
                                    </span>
                                  )}
                                </div>

                                {/* Badge Portineria posizionati sotto il titolo per non alterare l'allineamento orizzontale */}
                                {(app.gatehouse_only || app.for_gatehouse) && (
                                  <div className="mt-1 flex items-center gap-1.5 flex-wrap print:hidden">
                                    {app.gatehouse_only && (
                                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1 shrink-0 whitespace-nowrap" title="Visibile esclusivamente nel foglio portineria">
                                        <ShieldCheck size={11} className="text-emerald-700" /> Solo Portineria
                                      </span>
                                    )}
                                    {app.for_gatehouse && (() => {
                                      const arrival = portineriaArrivalMap.get(app.id);
                                      if (arrival?.arrivato) {
                                        return (
                                          <span 
                                            className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap shadow-xs"
                                            title={arrival.operatoreArrivo ? `Registrato da ${arrival.operatoreArrivo} (${arrival.scalaArrivo || 'Varco'})` : 'Arrivo smarcato al varco di portineria'}
                                          >
                                            <CheckCircle2 size={12} className="text-emerald-600 shrink-0" />
                                            <span>
                                              Arrivato ore {arrival.oraArrivo || '--:--'}
                                              {arrival.scalaArrivo ? ` · ${arrival.scalaArrivo}` : ''}
                                            </span>
                                          </span>
                                        );
                                      }
                                      if (arrival?.nonArrivato || isEndOfDayPassed(app.date)) {
                                        return (
                                          <span 
                                            className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-200 text-slate-700 border border-slate-300 inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                                            title="Chiuso automaticamente a fine giornata: ospite non arrivato"
                                          >
                                            <XCircle size={12} className="text-slate-500 shrink-0" />
                                            <span>Non arrivato</span>
                                          </span>
                                        );
                                      }
                                      return (
                                        <span 
                                          className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                                          title="Inviato alla portineria · In attesa dello smarcamento del custode"
                                        >
                                          <ShieldCheck size={12} className="text-amber-600 shrink-0" />
                                          <span>In attesa in portineria</span>
                                        </span>
                                      );
                                    })()}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Riferimento / Contatto a destra + Azioni rapide */}
                            <div className="flex items-center gap-2 sm:gap-3 shrink-0 ml-auto">
                              {/* Chip Luogo / Sede */}
                              {app.location && (
                                <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-slate-200 text-slate-800 border border-slate-300 inline-flex items-center gap-1 shrink-0 print:border-black">
                                  <MapPin size={11} className="print:hidden text-slate-500" />
                                  {highlightSearchText(app.location, activeSearchMatchId === app.id)}
                                </span>
                              )}

                              {/* Riferimento tra parentesi */}
                              {app.side_note && (
                                <span className="text-base sm:text-lg font-medium text-slate-700 print:text-black flex items-center gap-1">
                                  <FileText size={13} className="text-slate-400 shrink-0 print:hidden" />
                                  {highlightSearchText(app.side_note, activeSearchMatchId === app.id)}
                                </span>
                              )}

                              {/* AZIONI DESKTOP: Portineria + Concludi/Ripristina + Modifica + Elimina */}
                              <div className="no-print opacity-0 group-hover/app:opacity-100 transition flex items-center gap-1">
                                
                                {/* Badge / Tasto Rapido Portineria */}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleGatehouse(app.id, !app.for_gatehouse);
                                  }}
                                  className={`p-1 rounded-md transition cursor-pointer ${
                                    app.for_gatehouse
                                      ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200 ring-1 ring-emerald-400'
                                      : 'text-slate-300 hover:text-slate-600 hover:bg-slate-100 opacity-60'
                                  }`}
                                  title={
                                    app.for_gatehouse
                                      ? 'Incluso nel foglio Portineria (clicca per rimuovere)'
                                      : 'Non incluso in Portineria (clicca per includere)'
                                  }
                                >
                                  <ShieldCheck size={14} />
                                </button>

                                {/* Tasto Rapido Concludi / Ripristina (Archivio) */}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleConcluded(app.id, !app.is_concluded);
                                  }}
                                  className={`p-1 rounded-md transition cursor-pointer ${
                                    app.is_concluded
                                      ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                                      : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                                  }`}
                                  title={
                                    app.is_concluded
                                      ? 'Ripristina in agenda attiva'
                                      : 'Segna come concluso (nascondi dalla vista 2 settimane)'
                                  }
                                >
                                  {app.is_concluded ? <ArchiveRestore size={14} /> : <Check size={14} />}
                                </button>

                                <button
                                  onClick={() => {
                                    setEditingAppointment(app);
                                    setIsAppModalOpen(true);
                                  }}
                                  className="p-1 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded cursor-pointer"
                                  title="Modifica appuntamento"
                                >
                                  <Edit2 size={14} />
                                </button>

                                <button
                                  onClick={() => handleDeleteAppointment(app.id)}
                                  className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                                  title="Elimina"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>

                            </div>
                          </div>
                        )
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400 italic py-1 pl-2">
                      Nessun appuntamento registrato
                    </div>
                  )}

                </div>
              );
            })}
          </div>

          {/* PIÈ DI PAGINA */}
          <div className="mt-8 pt-4 border-t border-slate-200 text-center text-xs text-slate-500 font-medium">
            <div>{CREDIT_LABEL}</div>
            
            {/* Tasto discreto sblocco segreteria (SOLO SU MOBILE) */}
            {isMobileMode && (
              <div className="no-print mt-3">
                {!isAdminUnlocked ? (
                  <button
                    type="button"
                    onClick={() => setIsPinModalOpen(true)}
                    className="text-[11px] text-slate-400 hover:text-slate-600 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 transition cursor-pointer"
                  >
                    <Lock size={11} className="text-amber-500" /> Accesso Segreteria
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleLockAdmin}
                    className="text-[11px] text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 transition cursor-pointer font-bold"
                  >
                    <Unlock size={11} /> Blocca modifiche
                  </button>
                )}
              </div>
            )}
          </div>

        </div>
      </main>

      {/* ======================================================== */}
      {/* 3. MODALI DELL'APPLICAZIONE                              */}
      {/* ======================================================== */}
      <AppointmentModal
        isOpen={isAppModalOpen}
        onClose={() => setIsAppModalOpen(false)}
        onSave={handleSaveAppointment}
        onDelete={handleDeleteAppointment}
        initialData={editingAppointment}
        defaultDate={modalDefaultDate}
        contacts={contacts}
        onQuickSaveContact={handleSaveContact}
        arrivalStatus={editingAppointment ? portineriaArrivalMap.get(editingAppointment.id) : null}
      />

      <DailyNoteModal
        isOpen={isNoteModalOpen}
        onClose={() => setIsNoteModalOpen(false)}
        onSave={handleSaveNote}
        onDelete={handleDeleteNote}
        initialData={editingNote}
        defaultDate={modalDefaultDate}
      />

      <ContactsModal
        isOpen={isContactsModalOpen}
        onClose={() => setIsContactsModalOpen(false)}
        contacts={contacts}
        onSaveContact={handleSaveContact}
        onDeleteContact={handleDeleteContact}
        onSyncContacts={handleSyncContacts}
      />

      <ShareModal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        startDateStr={startDateStr}
        daysCount={daysCount}
        appointments={appointments}
        dailyNotes={dailyNotes}
        onTriggerPrint={handleExecutePrint}
      />

      
      <GatehouseModal
        isOpen={isGatehouseModalOpen}
        onClose={() => setIsGatehouseModalOpen(false)}
        appointments={appointments}
        incomingOrders={incomingOrders}
        onToggleGatehouse={handleToggleGatehouse}
        onQuickAddAccess={handleQuickAddGatehouse}
        onDeleteAppointment={handleDeleteAppointment}
        portineriaArrivalMap={portineriaArrivalMap}
      />

      <IncomingOrdersModal
        isOpen={isOrdersModalOpen}
        onClose={() => setIsOrdersModalOpen(false)}
        orders={incomingOrders}
        onSaveOrders={handleSaveIncomingOrders}
        onRefreshOrders={handleRefreshIncomingOrders}
      />

          <PinModal
        isOpen={isPinModalOpen}
        onClose={() => setIsPinModalOpen(false)}
        onSuccess={handlePinSuccess}
        correctPin={SECRET_PIN}
      />
    </div>
  );
}
