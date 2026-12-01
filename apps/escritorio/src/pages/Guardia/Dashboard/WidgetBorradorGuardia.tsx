// src/pages/Guardia/Dashboard/WidgetBorradorGuardia.tsx
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { db } from '../../../app/firebase-config';
import {
  doc,
  onSnapshot,
  setDoc,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { useUser } from '../../../context/UserContext';
import { toast } from 'sonner';
import {
  NotebookPen,
  Copy,
  Trash2,
  Check,
  Loader2,
  CloudOff,
} from 'lucide-react';
import Modal from '../../../components/Modal';
import './WidgetBorradorGuardia.css';

const FIRESTORE_COLLECTION = 'config_guardia';
const FIRESTORE_DOC_ID = 'borrador_guardia';
const LOCAL_STORAGE_KEY = 'bvvm_borrador_guardia';
const DEBOUNCE_MS = 800;
const ACTIVE_TYPING_GRACE_MS = 2500;

type EstadoGuardado = 'idle' | 'guardando' | 'guardado' | 'offline';

interface BorradorLocalCache {
  contenido: string;
  pendingSync: boolean;
  updatedAt: number;
}

interface BorradorFirestoreDoc {
  contenido?: string;
  actualizadoEn?: Timestamp | null;
  actualizadoPor?: string;
}

const formatearHora = (fecha: Date): string => {
  const horas = String(fecha.getHours()).padStart(2, '0');
  const mins = String(fecha.getMinutes()).padStart(2, '0');
  return `${horas}:${mins}`;
};

const leerCacheLocal = (): BorradorLocalCache | null => {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BorradorLocalCache>;
    if (typeof parsed.contenido === 'string') {
      return {
        contenido: parsed.contenido,
        pendingSync: Boolean(parsed.pendingSync),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
};

const guardarCacheLocal = (contenido: string, pendingSync: boolean) => {
  try {
    const payload: BorradorLocalCache = {
      contenido,
      pendingSync,
      updatedAt: Date.now(),
    };
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignorar errores de cuota o acceso restringido a localStorage
  }
};

const WidgetBorradorGuardia: React.FC = () => {
  const { miembroActivo } = useUser();

  const cacheInicialRef = useRef<BorradorLocalCache | null>(leerCacheLocal());

  const [contenido, setContenido] = useState<string>(
    () => cacheInicialRef.current?.contenido ?? ''
  );
  const [estadoGuardado, setEstadoGuardado] = useState<EstadoGuardado>(() =>
    cacheInicialRef.current?.pendingSync ? 'offline' : 'idle'
  );
  const [horaGuardado, setHoraGuardado] = useState<string>('');
  const [actualizadoPor, setActualizadoPor] = useState<string>('');
  const [modalLimpiarAbierto, setModalLimpiarAbierto] = useState(false);
  const [limpiando, setLimpiando] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const copiadoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Refs para sincronización segura sin pisar edición activa
  const contenidoActualRef = useRef<string>(contenido);
  const hasUnsavedChangesRef = useRef<boolean>(
    Boolean(cacheInicialRef.current?.pendingSync)
  );
  const isSavingRef = useRef<boolean>(false);
  const isFocusedRef = useRef<boolean>(false);
  const lastKeystrokeAtRef = useRef<number>(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    contenidoActualRef.current = contenido;
  }, [contenido]);

  const obtenerNombreAutor = useCallback((): string => {
    if (miembroActivo) {
      const completo = `${miembroActivo.nombre} ${miembroActivo.apellido}`.trim();
      if (completo) return completo;
    }
    return 'Guardia';
  }, [miembroActivo]);

  const autorRef = useRef<string>(obtenerNombreAutor());
  useEffect(() => {
    autorRef.current = obtenerNombreAutor();
  }, [obtenerNombreAutor]);

  // Guardado efectivo en Firestore
  const guardarEnFirestore = useCallback(async (textoAGuardar: string) => {
    isSavingRef.current = true;
    setEstadoGuardado('guardando');

    const autor = autorRef.current;

    try {
      await setDoc(
        doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID),
        {
          contenido: textoAGuardar,
          actualizadoEn: serverTimestamp(),
          actualizadoPor: autor,
        },
        { merge: true }
      );

      // Solo marcamos como guardado si el usuario no siguió escribiendo mientras guardaba
      if (contenidoActualRef.current === textoAGuardar) {
        hasUnsavedChangesRef.current = false;
        guardarCacheLocal(textoAGuardar, false);
        setEstadoGuardado('guardado');
        setHoraGuardado(formatearHora(new Date()));
        setActualizadoPor(autor);
      }
    } catch (err) {
      console.error('Error al guardar borrador de guardia:', err);
      guardarCacheLocal(contenidoActualRef.current, true);
      setEstadoGuardado('offline');
    } finally {
      isSavingRef.current = false;
    }
  }, []);

  // Suscripción en tiempo real a config_guardia/borrador_guardia
  useEffect(() => {
    const docRef = doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID);

    const unsub = onSnapshot(
      docRef,
      (snap) => {
        // Ignorar eco local inmediato de nuestras propias escrituras pendientes
        if (snap.metadata.hasPendingWrites) return;

        if (!snap.exists()) {
          // Si hay respaldo local pendiente de sincronizar, lo subimos al volver la red
          if (hasUnsavedChangesRef.current && contenidoActualRef.current.length > 0) {
            void guardarEnFirestore(contenidoActualRef.current);
          }
          return;
        }

        const data = snap.data() as BorradorFirestoreDoc;
        const textoRemoto = typeof data.contenido === 'string' ? data.contenido : '';
        const fechaRemota =
          data.actualizadoEn && typeof data.actualizadoEn.toDate === 'function'
            ? data.actualizadoEn.toDate()
            : null;
        const autorRemoto = typeof data.actualizadoPor === 'string' ? data.actualizadoPor : '';

        const escribiendoRecientemente =
          isFocusedRef.current &&
          Date.now() - lastKeystrokeAtRef.current < ACTIVE_TYPING_GRACE_MS;

        // Nunca pisar lo que el usuario está escribiendo o tiene pendiente de guardar
        if (hasUnsavedChangesRef.current || isSavingRef.current || escribiendoRecientemente) {
          return;
        }

        if (textoRemoto !== contenidoActualRef.current) {
          contenidoActualRef.current = textoRemoto;
          setContenido(textoRemoto);
        }

        guardarCacheLocal(textoRemoto, false);

        if (fechaRemota) {
          setHoraGuardado(formatearHora(fechaRemota));
          setEstadoGuardado('guardado');
        } else if (textoRemoto) {
          setEstadoGuardado('guardado');
        } else {
          setEstadoGuardado('idle');
          setHoraGuardado('');
        }

        if (autorRemoto) {
          setActualizadoPor(autorRemoto);
        }
      },
      (error) => {
        console.error('Error al suscribir al borrador de guardia:', error);
        if (contenidoActualRef.current) {
          setEstadoGuardado('offline');
        }
      }
    );

    return () => {
      unsub();
    };
  }, [guardarEnFirestore]);

  // Reintentar sincronización si había cambios pendientes al recuperar conectividad
  useEffect(() => {
    const handleOnline = () => {
      if (hasUnsavedChangesRef.current && !isSavingRef.current) {
        void guardarEnFirestore(contenidoActualRef.current);
      }
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [guardarEnFirestore]);

  // Si al montar había cambios locales pendientes por un microcorte anterior, sincronizar
  useEffect(() => {
    if (cacheInicialRef.current?.pendingSync) {
      void guardarEnFirestore(cacheInicialRef.current.contenido);
    }
  }, [guardarEnFirestore]);

  // Al desmontar el widget, vaciar timers y disparar guardado pendiente para no perder texto
  useEffect(() => {
    return () => {
      if (copiadoTimerRef.current) {
        clearTimeout(copiadoTimerRef.current);
        copiadoTimerRef.current = null;
      }
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        if (hasUnsavedChangesRef.current) {
          void setDoc(
            doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID),
            {
              contenido: contenidoActualRef.current,
              actualizadoEn: serverTimestamp(),
              actualizadoPor: autorRef.current,
            },
            { merge: true }
          ).catch(() => {
            guardarCacheLocal(contenidoActualRef.current, true);
          });
        }
      }
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nuevoTexto = e.target.value;
    contenidoActualRef.current = nuevoTexto;
    setContenido(nuevoTexto);

    lastKeystrokeAtRef.current = Date.now();
    hasUnsavedChangesRef.current = true;
    guardarCacheLocal(nuevoTexto, true);
    setEstadoGuardado('guardando');

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void guardarEnFirestore(contenidoActualRef.current);
    }, DEBOUNCE_MS);
  };

  const handleCopiarTexto = async () => {
    if (!contenido.trim()) return;
    try {
      await navigator.clipboard.writeText(contenido);
      setCopiado(true);
      if (copiadoTimerRef.current) {
        clearTimeout(copiadoTimerRef.current);
      }
      copiadoTimerRef.current = setTimeout(() => {
        setCopiado(false);
        copiadoTimerRef.current = null;
      }, 1500);
    } catch (err) {
      console.error('Error al copiar el borrador al portapapeles:', err);
      toast.error('No se pudo copiar el texto al portapapeles');
    }
  };

  const handleConfirmarLimpiar = async () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    setLimpiando(true);
    contenidoActualRef.current = '';
    setContenido('');
    hasUnsavedChangesRef.current = true;
    guardarCacheLocal('', true);

    const autor = autorRef.current;

    try {
      await setDoc(
        doc(db, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID),
        {
          contenido: '',
          actualizadoEn: serverTimestamp(),
          actualizadoPor: autor,
        },
        { merge: true }
      );
      hasUnsavedChangesRef.current = false;
      guardarCacheLocal('', false);
      setEstadoGuardado('guardado');
      setHoraGuardado(formatearHora(new Date()));
      setActualizadoPor(autor);
      setModalLimpiarAbierto(false);
      toast.success('Borrador de turno limpiado');
    } catch (err) {
      console.error('Error al limpiar borrador de guardia:', err);
      setEstadoGuardado('offline');
      setModalLimpiarAbierto(false);
      toast.warning('Limpiado localmente. Se sincronizará al volver la conexión.');
    } finally {
      setLimpiando(false);
    }
  };

  const renderIndicadorEstado = () => {
    if (estadoGuardado === 'guardando') {
      return (
        <span className="borrador-status borrador-status--saving" aria-live="polite">
          <Loader2 size={13} className="borrador-spinner" />
          <span>Guardando...</span>
        </span>
      );
    }

    if (estadoGuardado === 'offline') {
      return (
        <span
          className="borrador-status borrador-status--offline"
          title="Sin conexión con el servidor. Los cambios están respaldados localmente en este equipo."
          aria-live="polite"
        >
          <CloudOff size={13} />
          <span>Respaldo local</span>
        </span>
      );
    }

    if (estadoGuardado === 'guardado') {
      return (
        <span
          className="borrador-status borrador-status--saved"
          title={actualizadoPor ? `Última edición por ${actualizadoPor}` : 'Guardado en la nube'}
          aria-live="polite"
        >
          <Check size={13} />
          <span>{horaGuardado ? `Guardado · ${horaGuardado}` : 'Guardado'}</span>
        </span>
      );
    }

    return null;
  };

  return (
    <>
      <div className="widget-card widget-card-borrador">
        <div className="widget-header widget-borrador-header">
          <div className="widget-header-title-wrap">
            <h3 className="widget-title">
              <NotebookPen size={20} color="#0d9488" />
              Borrador de Turno
            </h3>
          </div>

          <div className="borrador-header-actions">
            {renderIndicadorEstado()}
            <button
              type="button"
              onClick={handleCopiarTexto}
              className={`btn-borrador-copiar ${copiado ? 'btn-borrador-copiar--copiado' : ''}`}
              disabled={!contenido.trim()}
              title="Copiar todo el borrador al portapapeles"
            >
              {copiado ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiado ? 'Copiado' : 'Copiar'}</span>
            </button>
            <button
              type="button"
              onClick={() => setModalLimpiarAbierto(true)}
              className="btn-borrador-limpiar"
              disabled={!contenido.trim()}
              title="Limpiar el borrador de turno"
            >
              <Trash2 size={14} />
              <span>Limpiar</span>
            </button>
          </div>
        </div>

        <div className="borrador-body">
          <textarea
            className="borrador-textarea"
            value={contenido}
            onChange={handleChange}
            onFocus={() => {
              isFocusedRef.current = true;
            }}
            onBlur={() => {
              isFocusedRef.current = false;
            }}
            rows={9}
            placeholder="Anotá rápido QTH, teléfonos, llamados o recordatorios del turno..."
            aria-label="Borrador de Turno"
            spellCheck={false}
          />
          {actualizadoPor && horaGuardado && (
            <div className="borrador-meta-footer">
              <span className="borrador-meta-autor">
                Última edición: <strong>{actualizadoPor}</strong>
              </span>
              <span className="borrador-meta-hint">Guardado automático</span>
            </div>
          )}
        </div>
      </div>

      <Modal
        isOpen={modalLimpiarAbierto}
        onClose={() => !limpiando && setModalLimpiarAbierto(false)}
        title="Limpiar Borrador de Turno"
        maxWidth="440px"
        closeOnBackdropClick={!limpiando}
      >
        <div className="borrador-modal-confirm">
          <div className="modal-info-box">
            <p className="modal-info-row">
              ¿Estás seguro de que querés vaciar todo el contenido del{' '}
              <strong>Borrador de Turno</strong>?
            </p>
            <p className="modal-info-desc">
              Esta acción borrará las anotaciones actuales para todos los operadores de guardia.
            </p>
          </div>

          <div className="modal-solido-actions modal-solido-actions--row">
            <button
              type="button"
              className="btn-solido-secondary"
              onClick={() => setModalLimpiarAbierto(false)}
              disabled={limpiando}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="btn-solido-primary"
              onClick={handleConfirmarLimpiar}
              disabled={limpiando}
            >
              <Trash2 size={16} />
              {limpiando ? 'Limpiando...' : 'Sí, limpiar'}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
};

export default WidgetBorradorGuardia;
