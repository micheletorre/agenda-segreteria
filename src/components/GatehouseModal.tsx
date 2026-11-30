import React, { useState, useMemo } from 'react';
import { 
  X, 
  Printer, 
  ShieldCheck, 
  Plus, 
  Trash2,
  ExternalLink,
  CheckCircle2,
  RefreshCw,
  XCircle,
  Package
} from 'lucide-react';
import type { Appointment } from '../types';
import type { IncomingOrder } from '../utils/incomingOrdersSync';
import { toISODate, formatGatehouseDate, parseTimeToMinutes } from '../utils/dateUtils';
import { usePortineriaShifts, getPortineriaUrlForDate } from '../utils/portineriaShifts';
import { syncDateToPortineria, isEndOfDayPassed, type PortineriaAppointmentItem } from '../utils/portineriaSync';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  appointments: Appointment[];
  incomingOrders?: IncomingOrder[];
  onToggleGatehouse: (id: string, forGatehouse: boolean) => void;
  onQuickAddAccess: (item: Partial<Appointment>) => void;
  onDeleteAppointment?: (id: string) => void;
  portineriaArrivalMap?: Map<string, PortineriaAppointmentItem>;
}

export const GatehouseModal: React.FC<Props> = ({
  isOpen,
  onClose,
  appointments,
  incomingOrders = [],
  onToggleGatehouse,
  onQuickAddAccess,
  onDeleteAppointment,
  portineriaArrivalMap,
}) => {
  // Data selezionata di default: domani (la segreteria stampa la sera per il giorno dopo)
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toISODate(d);
  });

  // Modalità aggiunta rapida
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [newTime, setNewTime] = useState('h 10.00');
  const [newLocation, setNewLocation] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newNote, setNewNote] = useState('');
  const [newOnlyGatehouse, setNewOnlyGatehouse] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncDone, setSyncDone] = useState(false);
  const [excludedOrderIds, setExcludedOrderIds] = useState<Set<string>>(new Set());

  const handleManualSync = async () => {
    setIsSyncing(true);
    setSyncDone(false);
    try {
      await syncDateToPortineria(selectedDate, appointments);
      setSyncDone(true);
      setTimeout(() => setSyncDone(false), 2600);
    } finally {
      setIsSyncing(false);
    }
  };

  const todayIso = useMemo(() => toISODate(new Date()), []);
  const tomorrowIso = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toISODate(d);
  }, []);

  // Assicura che la data attualmente visualizzata nel foglio sia sempre sincronizzata su Portineria
  React.useEffect(() => {
    if (isOpen && selectedDate) {
      syncDateToPortineria(selectedDate, appointments);
    }
  }, [isOpen, selectedDate, appointments]);

  // Tutti gli appuntamenti della data selezionata, rigorosamente in ordine cronologico
  const dayAppointments = useMemo(() => {
    return appointments
      .filter((a) => a.date === selectedDate)
      .sort((a, b) => {
        const timeA = parseTimeToMinutes(a.time_label);
        const timeB = parseTimeToMinutes(b.time_label);
        if (timeA !== timeB) return timeA - timeB;
        return (a.order_index ?? 0) - (b.order_index ?? 0);
      });
  }, [appointments, selectedDate]);

  // Appuntamenti abilitati per la portineria (for_gatehouse === true), sempre in ordine cronologico / di arrivo
  const gatehouseItems = useMemo(() => {
    return dayAppointments
      .filter((a) => a.for_gatehouse)
      .sort((a, b) => {
        const timeA = parseTimeToMinutes(a.time_label);
        const timeB = parseTimeToMinutes(b.time_label);
        if (timeA !== timeB) return timeA - timeB;
        return (a.order_index ?? 0) - (b.order_index ?? 0);
      });
  }, [dayAppointments]);

  // Pacchi / ordini in arrivo previsti per la data selezionata (non ancora consegnati)
  const dayOrders = useMemo(() => {
    return incomingOrders.filter((o) => {
      if (o.status === 'CONSEGNATO') return false;
      if (o.expectedDate === selectedDate) return true;
      if (!o.expectedDate && selectedDate === todayIso && o.status === 'IN_CONSEGNA_OGGI') return true;
      return false;
    });
  }, [incomingOrders, selectedDate, todayIso]);

  const gatehouseOrders = useMemo(() => {
    return dayOrders.filter((o) => !excludedOrderIds.has(o.id));
  }, [dayOrders, excludedOrderIds]);

  const toggleOrderInclusion = (orderId: string) => {
    setExcludedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  // Turni e custodi in servizio nella data selezionata (in tempo reale da Supabase Cloud)
  const portineriaShifts = usePortineriaShifts(selectedDate);

  // Lista ordinata dei custodi in servizio per la firma del foglio
  const custodiansForSignature = useMemo(() => {
    const list: { nome: string; turno: string; orario?: string }[] = [];
    portineriaShifts.mattina.forEach((p) =>
      list.push({ nome: p.nome, turno: 'Mattina', orario: p.orario })
    );
    portineriaShifts.cavallo.forEach((p) =>
      list.push({ nome: p.nome, turno: 'Cavallo', orario: p.orario })
    );
    portineriaShifts.pomeriggio.forEach((p) =>
      list.push({ nome: p.nome, turno: 'Pomeriggio', orario: p.orario })
    );
    portineriaShifts.notte.forEach((p) =>
      list.push({ nome: p.nome, turno: 'Notte', orario: p.orario })
    );
    return list;
  }, [portineriaShifts]);

  // Numero di righe vuote per riempire il foglio A4 mantenendo sempre almeno 3 righe di spazio tra appuntamenti e pacchi
  const extraCustodianRows = Math.max(0, custodiansForSignature.length - 3);
  const TOTAL_GRID_ROWS = 21 - extraCustodianRows;
  const estimateRowWeight = (text: string) => Math.max(1, Math.ceil((text || '').length / 52));
  const occupiedTopRows =
    gatehouseItems.length > 0
      ? gatehouseItems.reduce((acc, item) => acc + estimateRowWeight(`${item.title} ${item.side_note || ''}`), 0)
      : 1;
  const occupiedOrderRows = gatehouseOrders.length > 0
    ? 1 + gatehouseOrders.reduce(
        (acc, o) =>
          acc + estimateRowWeight(`[PACCO ${o.supplier}] ${o.itemsSummary} (Reparto: ${o.department || 'da assegnare'}) ${o.notes || ''}`),
        0
      )
    : 0;
  const fillerRowCount = Math.max(3, TOTAL_GRID_ROWS - occupiedTopRows - occupiedOrderRows);

  if (!isOpen) return null;

  const handlePrint = () => {
    document.body.classList.add('printing-gatehouse');
    const cleanup = () => {
      document.body.classList.remove('printing-gatehouse');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    
    setTimeout(() => {
      window.print();
    }, 150);
  };

  const handleQuickAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDesc.trim()) return;

    let formattedSideNote = newNote.trim();
    if (formattedSideNote && !formattedSideNote.startsWith('(')) {
      formattedSideNote = `(${formattedSideNote})`;
    }

    onQuickAddAccess({
      id: `app-gh-${Date.now()}`,
      date: selectedDate,
      time_label: newTime.trim() || 'in giornata',
      location: newLocation.trim(),
      title: newDesc.trim(),
      side_note: formattedSideNote,
      category: 'standard',
      for_gatehouse: true,
      gatehouse_only: newOnlyGatehouse,
    });

    setNewDesc('');
    setNewNote('');
    setNewOnlyGatehouse(true);
    setShowQuickAdd(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 sm:p-4 backdrop-blur-xs animate-in fade-in duration-150 print:static print:inset-auto print:p-0 print:bg-transparent print:z-auto print:block">
      <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[96vh] flex flex-col border border-slate-200 overflow-hidden print:border-none print:shadow-none print:rounded-none print:max-h-none print:overflow-visible print:w-full print:block">
        
        {/* HEADER MODALE (NASCOSTO IN STAMPA) */}
        <div className="no-print px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              <ShieldCheck size={20} />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold leading-tight flex items-center gap-2">
                Foglio Portineria - Accessi e Appuntamenti
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-semibold">
                  A4 Ufficiale
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Seleziona il giorno, controlla gli accessi autorizzati e avvia la stampa per la portineria
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        {/* BARRA CONTROLLI E SELEZIONE DATA (NASCOSTA IN STAMPA) */}
        <div className="no-print p-4 bg-slate-50 border-b border-slate-200 shrink-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            
            {/* Selettore rapido giorno */}
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">Giorno di consegna:</span>
              <button
                type="button"
                onClick={() => setSelectedDate(todayIso)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer border ${
                  selectedDate === todayIso
                    ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                Oggi ({todayIso.split('-').slice(1).reverse().join('/')})
              </button>

              <button
                type="button"
                onClick={() => setSelectedDate(tomorrowIso)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer border ${
                  selectedDate === tomorrowIso
                    ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                Domani ({tomorrowIso.split('-').slice(1).reverse().join('/')})
              </button>

              <div className="relative">
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="px-3 py-1.5 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                />
              </div>
            </div>

            {/* Azioni Rapide Stampa, Sincronizza e Aggiungi */}
            <div className="flex items-center gap-2 ml-auto flex-wrap">
              <button
                type="button"
                onClick={handleManualSync}
                disabled={isSyncing}
                title="Forza l'invio immediato di questa giornata al Registro Accessi della Portineria"
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  syncDone
                    ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                    : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                }`}
              >
                <RefreshCw size={13} className={`${isSyncing ? 'animate-spin' : ''} shrink-0`} />
                <span>{syncDone ? 'Sincronizzato ✓' : isSyncing ? 'Sincronizzazione...' : 'Sincronizza ora'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowQuickAdd(!showQuickAdd)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              >
                <Plus size={14} className="text-emerald-600" />
                {showQuickAdd ? 'Chiudi inserimento' : '+ Aggiungi Accesso Rapido'}
              </button>

              <button
                type="button"
                onClick={handlePrint}
                className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-md transition cursor-pointer whitespace-nowrap"
              >
                <Printer size={15} />
                Stampa Foglio A4
              </button>
            </div>

          </div>

          {/* SCHEDA PERSONALE PORTINERIA DI TURNO */}
          <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white p-3 rounded-xl border border-slate-700 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 flex items-center justify-center shrink-0">
                <ShieldCheck size={16} />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                  <span>Custodi in servizio ({portineriaShifts.giornoNome} {selectedDate.split('-').reverse().join('/')}):</span>
                  {portineriaShifts.isReale ? (
                    <span className="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-1.5 py-0.2 rounded font-bold normal-case">
                      Cloud Portineria
                    </span>
                  ) : (
                    <span className="text-[10px] bg-slate-700 text-slate-300 px-1.5 py-0.2 rounded font-medium normal-case">
                      Stima Teorica
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 flex-wrap mt-0.5 text-xs">
                  {portineriaShifts.mattina.length > 0 && (
                    <span className="inline-flex items-center gap-1 font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-md">
                      ☀️ Mattina: <strong className="text-white">{portineriaShifts.mattina.map((p) => p.nome).join(', ')}</strong> ({portineriaShifts.mattina[0]?.orario})
                    </span>
                  )}
                  {portineriaShifts.cavallo.length > 0 && (
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                      🌿 Cavallo: <strong className="text-white">{portineriaShifts.cavallo.map((p) => p.nome).join(', ')}</strong> ({portineriaShifts.cavallo[0]?.orario})
                    </span>
                  )}
                  {portineriaShifts.pomeriggio.length > 0 && (
                    <span className="inline-flex items-center gap-1 font-semibold text-sky-300 bg-sky-500/10 border border-sky-500/30 px-2 py-0.5 rounded-md">
                      🌇 Pomeriggio: <strong className="text-white">{portineriaShifts.pomeriggio.map((p) => p.nome).join(', ')}</strong> ({portineriaShifts.pomeriggio[0]?.orario})
                    </span>
                  )}
                  {portineriaShifts.notte.length > 0 && (
                    <span className="inline-flex items-center gap-1 font-semibold text-purple-300 bg-purple-500/10 border border-purple-500/30 px-2 py-0.5 rounded-md">
                      🌙 Notte: <strong className="text-white">{portineriaShifts.notte.map((p) => p.nome).join(', ')}</strong> ({portineriaShifts.notte[0]?.orario})
                    </span>
                  )}
                </div>
                {portineriaShifts.assentiSpeciali.length > 0 && (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-200/90 flex-wrap">
                    <span className="font-semibold text-slate-400">Assenti:</span>
                    {portineriaShifts.assentiSpeciali.map((a) => (
                      <span key={a.nome} className="inline-flex items-center gap-1 bg-amber-500/15 border border-amber-500/30 text-amber-300 px-1.5 py-0.5 rounded text-[11px] font-medium">
                        {a.nome} <span className="opacity-80">({a.note || 'assente'})</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <a
              href={getPortineriaUrlForDate(selectedDate)}
              target="_blank"
              rel="noopener noreferrer"
              className="self-start md:self-auto px-3 py-1.5 rounded-lg bg-slate-700/80 hover:bg-slate-700 text-amber-300 border border-slate-600 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shrink-0"
              title="Apri l'app Turni Portineria centrata su questa data"
            >
              <span>Vedi Turni Portineria</span>
              <ExternalLink size={13} className="text-amber-400" />
            </a>
          </div>

          {/* Form Inserimento Rapido */}
          {showQuickAdd && (
            <form onSubmit={handleQuickAddSubmit} className="p-3 bg-white rounded-xl border border-emerald-200 shadow-sm space-y-2 animate-in fade-in duration-100">
              <div className="text-xs font-bold text-emerald-900">Nuovo accesso/fornitore per il {formatGatehouseDate(selectedDate)}:</div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  type="text"
                  placeholder="Orario (es. h 10.30, in mattinata)"
                  value={newTime}
                  onChange={(e) => setNewTime(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 text-slate-800"
                />
                <input
                  type="text"
                  placeholder="Luogo (es. DEAS, Boehringer, Nexi)"
                  value={newLocation}
                  onChange={(e) => setNewLocation(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 text-slate-800"
                />
                <input
                  type="text"
                  placeholder="Descrizione ditta, nomi, targa mezzo"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 text-slate-800 sm:col-span-2"
                  required
                />
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 max-w-xl w-full">
                  <input
                    type="text"
                    placeholder="Referente interno tra parentesi (es. Paolini, Ferrante)"
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 text-slate-800 flex-1"
                  />
                  <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none shrink-0 bg-slate-50 px-2 py-1 rounded border border-slate-200">
                    <input
                      type="checkbox"
                      checked={newOnlyGatehouse}
                      onChange={(e) => setNewOnlyGatehouse(e.target.checked)}
                      className="w-3.5 h-3.5 rounded text-amber-600 accent-amber-600 cursor-pointer"
                    />
                    <span className="font-medium text-slate-800">Solo Portineria</span>
                    <span className="text-[10px] text-slate-500">(non mostrare in agenda)</span>
                  </label>
                </div>
                <div className="flex gap-2 shrink-0 self-end sm:self-auto">
                  <button
                    type="button"
                    onClick={() => setShowQuickAdd(false)}
                    className="px-3 py-1 text-xs text-slate-600 hover:text-slate-800 cursor-pointer"
                  >
                    Annulla
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 cursor-pointer"
                  >
                    Inserisci
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Checklist appuntamenti del giorno */}
          {dayAppointments.length > 0 && (
            <div className="bg-white p-3 rounded-xl border border-slate-200">
              <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2 flex items-center justify-between">
                <span>Appuntamenti registrati in agenda per questa data ({dayAppointments.length}):</span>
                <span className="text-emerald-700 font-semibold lowercase">
                  {gatehouseItems.length} inclusi nel foglio portineria
                </span>
              </div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                {dayAppointments.map((app) => (
                  <div
                    key={app.id}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs transition ${
                      app.for_gatehouse
                        ? 'bg-emerald-50/80 border-emerald-300 text-emerald-950 font-medium'
                        : 'bg-slate-50 border-slate-200 text-slate-600'
                    }`}
                  >
                    <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={Boolean(app.for_gatehouse)}
                        onChange={(e) => onToggleGatehouse(app.id, e.target.checked)}
                        className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 accent-emerald-600 cursor-pointer"
                      />
                      <span className="font-bold text-slate-700 shrink-0">{app.time_label}</span>
                      {app.location && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-[10px] font-bold text-slate-700 shrink-0">
                          {app.location}
                        </span>
                      )}
                      {app.gatehouse_only && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold shrink-0 border border-amber-300">
                          Solo Portineria
                        </span>
                      )}
                      <span className="truncate">{app.title}</span>
                      {app.side_note && <span className="text-slate-500 shrink-0">{app.side_note}</span>}

                      {app.for_gatehouse && (() => {
                        const arrival = portineriaArrivalMap?.get(app.id);
                        if (arrival?.arrivato) {
                          return (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0 border border-emerald-300 inline-flex items-center gap-1 whitespace-nowrap">
                              <CheckCircle2 size={10} className="text-emerald-700 shrink-0" />
                              Arrivato {arrival.oraArrivo ? `ore ${arrival.oraArrivo}` : ''}
                            </span>
                          );
                        }
                        if (arrival?.nonArrivato || isEndOfDayPassed(selectedDate)) {
                          return (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-bold shrink-0 border border-slate-300 inline-flex items-center gap-1 whitespace-nowrap">
                              <XCircle size={10} className="text-slate-500 shrink-0" />
                              Non arrivato
                            </span>
                          );
                        }
                        return (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 text-[10px] font-semibold shrink-0 border border-amber-200 inline-flex items-center gap-1 whitespace-nowrap">
                            In attesa
                          </span>
                        );
                      })()}
                    </label>

                    {onDeleteAppointment && (
                      <button
                        type="button"
                        onClick={() => {
                          if (confirm('Eliminare questo appuntamento?')) {
                            onDeleteAppointment(app.id);
                          }
                        }}
                        className="p-1 text-slate-400 hover:text-red-600 transition ml-2 cursor-pointer"
                        title="Elimina"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Lista pacchi / ordini in arrivo previsti per questa data */}
          {dayOrders.length > 0 && (
            <div className="bg-amber-50/70 rounded-xl border border-amber-200 p-3">
              <div className="text-[11px] font-bold text-amber-900 uppercase tracking-wider mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5">
                  <Package size={13} className="text-amber-700" />
                  Pacchi / Ordini in arrivo per questa data ({gatehouseOrders.length}/{dayOrders.length} inclusi nella stampa):
                </span>
                <span className="text-[10px] font-normal text-amber-700">Spunta per includere o escludere dal foglio</span>
              </div>
              <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
                {dayOrders.map((ord) => {
                  const isIncluded = !excludedOrderIds.has(ord.id);
                  return (
                    <label
                      key={ord.id}
                      className="flex items-center gap-2 text-xs bg-white px-2.5 py-1.5 rounded-lg border border-amber-100 hover:bg-amber-50/40 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={isIncluded}
                        onChange={() => toggleOrderInclusion(ord.id)}
                        className="w-3.5 h-3.5 rounded text-amber-600 focus:ring-amber-500 cursor-pointer shrink-0"
                      />
                      <span className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-300 text-[10px] font-bold shrink-0 whitespace-nowrap">
                        {ord.supplier}
                      </span>
                      <span className="text-slate-600 font-semibold shrink-0 whitespace-nowrap">
                        {ord.company}
                      </span>
                      <span className="truncate font-medium text-slate-900">{ord.itemsSummary}</span>
                      {ord.department && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 text-[10px] font-bold shrink-0 whitespace-nowrap ml-auto">
                          {ord.department}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          )}

        </div>

        {/* ANTEPRIMA DEL DOCUMENTO A4 PER LA PORTINERIA (STAMPABILE) */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-200/70 flex justify-center print:p-0 print:m-0 print:bg-transparent print:overflow-visible print:block">
          <div 
            id="gatehouse-print-area" 
            className="gatehouse-sheet bg-white text-black p-8 sm:p-10 shadow-lg border border-slate-300 w-full max-w-[210mm] min-h-[297mm] flex flex-col justify-between font-montserrat print:shadow-none print:border-none print:p-0 print:m-0 print:w-full print:min-h-0"
            style={{ fontFamily: 'Montserrat, sans-serif' }}
          >
            <div>
              {/* TITOLO SUPERIORE */}
              <div className="border border-black py-2 px-4 text-center mb-3 print:mb-2 bg-slate-50/50 print:bg-transparent">
                <h1 className="text-lg sm:text-xl font-bold tracking-wide uppercase text-black m-0">
                  AGENDA APPUNTAMENTI E ACCESSI
                </h1>
              </div>

              {/* DATA CENTRATA IN ITALIANO PER ESTESO */}
              <div className="text-center font-bold text-base sm:text-lg text-black mb-4 print:mb-3 lowercase">
                {formatGatehouseDate(selectedDate)}
              </div>

              {/* TABELLA A 3 COLONNE IDENTICA AL DOCUMENTO CARTACEO */}
              <div className="border-t border-l border-r border-black">
                <table className="w-full border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-black bg-slate-100/70 text-black font-bold uppercase text-[11px] sm:text-xs print:bg-slate-100">
                      <th className="border-r border-black py-2 px-3 text-left w-[18%]">ORA</th>
                      <th className="border-r border-black py-2 px-3 text-left w-[22%]">LUOGO</th>
                      <th className="py-2 px-3 text-left w-[60%]">DESCRIZIONE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gatehouseItems.length > 0 ? (
                      gatehouseItems.map((item, idx) => (
                        <tr 
                          key={item.id} 
                          className={`border-b border-black align-top ${idx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'}`}
                        >
                          <td className="border-r border-black py-1.5 px-3 font-semibold text-black whitespace-nowrap">
                            {item.time_label}
                          </td>
                          <td className="border-r border-black py-1.5 px-3 font-medium text-black">
                            {item.location || ''}
                          </td>
                          <td className="py-1.5 px-3 text-black">
                            <span className="font-medium">{item.title}</span>
                            {item.side_note && (
                              <span className="ml-2 font-normal text-slate-800">{item.side_note}</span>
                            )}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr className="border-b border-black">
                        <td className="border-r border-black py-1.5 px-3 font-medium text-slate-400"></td>
                        <td className="border-r border-black py-1.5 px-3 font-medium text-slate-400"></td>
                        <td className="py-2 px-3 italic text-slate-600 font-medium">
                          Nessun appuntamento
                        </td>
                      </tr>
                    )}

                    {/* RIGHE VUOTE INTERMEDIE PER ANNOTAZIONI PORTINERIA */}
                    {Array.from({ length: fillerRowCount }).map((_, i) => (
                      <tr key={`filler-${i}`} className="border-b border-black/70 h-6 print:h-[19px]">
                        <td className="border-r border-black py-0.5 print:py-0 px-3">&nbsp;</td>
                        <td className="border-r border-black py-0.5 print:py-0 px-3">&nbsp;</td>
                        <td className="py-0.5 print:py-0 px-3">&nbsp;</td>
                      </tr>
                    ))}

                    {/* SEZIONE PACCHI / ORDINI IN ARRIVO IN FONDO AL FOGLIO */}
                    {gatehouseOrders.length > 0 && (
                      <>
                        <tr className="border-t-2 border-b border-black bg-slate-100/80 print:bg-slate-100">
                          <td colSpan={3} className="py-1 px-3 text-[11px] font-bold uppercase tracking-wider text-black">
                            CONSEGNE PACCHI / ORDINI IN ARRIVO
                          </td>
                        </tr>
                        {gatehouseOrders.map((ord, oIdx) => (
                          <tr
                            key={`ord-${ord.id}`}
                            className={`border-b border-black align-top text-xs ${oIdx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'}`}
                          >
                            <td className="border-r border-black py-1 px-3 font-semibold text-black whitespace-nowrap">
                              in giornata
                            </td>
                            <td className="border-r border-black py-1 px-3 font-medium text-black">
                              {ord.company || ''}
                            </td>
                            <td className="py-1 px-3 text-black leading-snug">
                              <span className="font-bold">[PACCO {ord.supplier}]</span>{' '}
                              <span className="font-medium">{ord.itemsSummary}</span>
                              {ord.department ? (
                                <span className="ml-2 font-bold text-black">
                                  (Reparto: {ord.department})
                                </span>
                              ) : (
                                <span className="ml-2 font-bold text-black">
                                  (Reparto da assegnare)
                                </span>
                              )}
                              {ord.notes && (
                                <span className="ml-2 font-normal text-slate-700">
                                  · {ord.notes}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* SEZIONE FIRME IN BASSO IDENTICA AL MODULO CARTACEO */}
            <div className="mt-4 pt-2 print:mt-3 print:pt-2">
              <div className="grid grid-cols-2 gap-8 items-end">
                {/* Sinistra: Firma per Ricevuta */}
                <div className="space-y-6">
                  <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-black">
                    FIRMA PER RICEVUTA
                  </div>
                  <div className="border-b border-black w-4/5 h-6"></div>
                </div>

                {/* Destra: Firma Portiere per Visione con nome del dipendente di fianco alla riga */}
                <div className="space-y-1.5">
                  <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-black pb-0.5">
                    NOME E FIRMA PORTIERE PER VISIONE
                  </div>
                  {custodiansForSignature.length > 0 ? (
                    custodiansForSignature.map((c, idx) => (
                      <div key={idx} className="flex items-end justify-between gap-3 pt-0.5">
                        <span className="text-[11px] sm:text-xs font-bold text-black shrink-0 min-w-[135px]">
                          {c.nome} <span className="text-[10px] font-normal text-slate-700">({c.turno})</span>:
                        </span>
                        <div className="border-b border-dotted border-black flex-1 h-4"></div>
                      </div>
                    ))
                  ) : (
                    <>
                      <div className="border-b border-dotted border-black h-4 w-full"></div>
                      <div className="border-b border-dotted border-black h-4 w-full"></div>
                      <div className="border-b border-dotted border-black h-4 w-full"></div>
                      <div className="border-b border-dotted border-black h-4 w-full"></div>
                    </>
                  )}
                  {/* Se ci sono meno di 3 portieri in servizio (es. la domenica), aggiungi riga per eventuale sostituto */}
                  {custodiansForSignature.length > 0 && custodiansForSignature.length < 3 && (
                    <div className="flex items-end justify-between gap-3 pt-0.5">
                      <span className="text-[10px] text-slate-500 italic shrink-0 min-w-[135px]">
                        Altro / Sostituto:
                      </span>
                      <div className="border-b border-dotted border-black flex-1 h-4"></div>
                    </div>
                  )}
                </div>
              </div>

              {/* Dicitura Sviluppo in Montserrat a fondo pagina */}
              <div className="mt-6 pt-2 border-t border-slate-300 text-[10px] text-slate-500 text-center font-medium">
                Sviluppo e supporto: Michele Torre
              </div>
            </div>

          </div>
        </div>

        {/* FOOTER AZIONI MODALE (NASCOSTO IN STAMPA) */}
        <div className="no-print px-5 py-3 bg-white border-t border-slate-200 flex items-center justify-between shrink-0">
          <div className="text-xs text-slate-500 font-medium">
            Foglio impaginato a <strong className="text-slate-800">scala 100%</strong> pronto per stampa diretta su A4 o salvataggio PDF.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 font-semibold text-xs transition cursor-pointer"
            >
              Chiudi
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-black text-white font-bold text-xs flex items-center gap-1.5 shadow-md transition cursor-pointer"
            >
              <Printer size={15} /> Avvia Stampa A4
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
