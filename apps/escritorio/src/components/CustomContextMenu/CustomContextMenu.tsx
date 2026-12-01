// src/components/CustomContextMenu/CustomContextMenu.tsx
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Scissors, Copy, ClipboardPaste, CheckSquare } from 'lucide-react';
import './CustomContextMenu.css';

interface ContextMenuState {
  x: number;
  y: number;
  isEditable: boolean;
  hasSelection: boolean;
  selectedText: string;
  targetEl: HTMLElement | null;
  selectionStart: number | null;
  selectionEnd: number | null;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const isTextInputOrTextarea = (
  el: HTMLElement | null
): el is HTMLInputElement | HTMLTextAreaElement => {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const type = (el.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return false;
};

const isElementEditable = (el: HTMLElement | null): boolean => {
  if (!el) return false;
  if (isTextInputOrTextarea(el)) {
    return !el.disabled && !el.readOnly;
  }
  return Boolean(el.isContentEditable);
};

const getSelectedTextInfo = (
  targetEl: HTMLElement | null
): { selectedText: string; selectionStart: number | null; selectionEnd: number | null } => {
  if (isTextInputOrTextarea(targetEl)) {
    const start = targetEl.selectionStart;
    const end = targetEl.selectionEnd;
    if (start !== null && end !== null && end > start) {
      return {
        selectedText: targetEl.value.slice(start, end),
        selectionStart: start,
        selectionEnd: end,
      };
    }
    return {
      selectedText: '',
      selectionStart: start,
      selectionEnd: end,
    };
  }

  const selection = window.getSelection()?.toString() ?? '';
  return {
    selectedText: selection,
    selectionStart: null,
    selectionEnd: null,
  };
};

const setNativeInputValue = (
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
  cursorPos: number
) => {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;

  if (nativeSetter) {
    nativeSetter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }

  el.focus();
  try {
    el.setSelectionRange(cursorPos, cursorPos);
  } catch {
    // Algunos tipos de input (como email/number) no soportan setSelectionRange
  }

  el.dispatchEvent(new Event('input', { bubbles: true }));
};

const escribirEnPortapapeles = async (texto: string): Promise<boolean> => {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(texto);
      return true;
    }
  } catch {
    // Fallback a execCommand si la API de portapapeles falla por foco/permisos
  }

  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
};

const CustomContextMenu: React.FC = () => {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [posicion, setPosicion] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const menuRef = useRef<HTMLDivElement | null>(null);

  const cerrarMenu = useCallback(() => {
    setMenu(null);
  }, []);

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      // Bloquear siempre el menú contextual nativo de WebView2 / navegador
      e.preventDefault();

      const rawTarget = e.target as HTMLElement | null;
      const editableTarget =
        rawTarget?.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') as HTMLElement | null;
      const targetEl = editableTarget ?? rawTarget;

      const isEditable = isElementEditable(targetEl);
      const { selectedText, selectionStart, selectionEnd } = getSelectedTextInfo(targetEl);
      const hasSelection = selectedText.length > 0;

      if (!isEditable && !hasSelection) {
        setMenu(null);
        return;
      }

      setPosicion({ left: e.clientX, top: e.clientY });
      setMenu({
        x: e.clientX,
        y: e.clientY,
        isEditable,
        hasSelection,
        selectedText,
        targetEl,
        selectionStart,
        selectionEnd,
      });
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) {
        return;
      }
      setMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null);
      }
    };

    const handleScrollOrResize = () => {
      setMenu(null);
    };

    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('mousedown', handleMouseDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('blur', handleScrollOrResize);

    return () => {
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('mousedown', handleMouseDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('blur', handleScrollOrResize);
    };
  }, []);

  // Ajustar posición para que el menú nunca se corte fuera de la ventana
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;

    const rect = menuRef.current.getBoundingClientRect();
    const margin = 8;
    const maxLeft = window.innerWidth - rect.width - margin;
    const maxTop = window.innerHeight - rect.height - margin;

    const nextLeft = Math.max(margin, Math.min(menu.x, maxLeft));
    const nextTop = Math.max(margin, Math.min(menu.y, maxTop));

    setPosicion({ left: nextLeft, top: nextTop });
  }, [menu]);

  const handleCortar = async () => {
    if (!menu || !menu.isEditable || !menu.hasSelection) return;
    const { targetEl, selectedText, selectionStart, selectionEnd } = menu;
    cerrarMenu();

    await escribirEnPortapapeles(selectedText);

    if (isTextInputOrTextarea(targetEl)) {
      const start = selectionStart ?? targetEl.selectionStart ?? 0;
      const end = selectionEnd ?? targetEl.selectionEnd ?? start;
      const nextValue = targetEl.value.slice(0, start) + targetEl.value.slice(end);
      setNativeInputValue(targetEl, nextValue, start);
    } else if (targetEl?.isContentEditable) {
      targetEl.focus();
      document.execCommand('delete');
    }
  };

  const handleCopiar = async () => {
    if (!menu || !menu.hasSelection) return;
    const { selectedText } = menu;
    cerrarMenu();

    await escribirEnPortapapeles(selectedText);
  };

  const handlePegar = async () => {
    if (!menu || !menu.isEditable) return;
    const { targetEl, selectionStart, selectionEnd } = menu;
    cerrarMenu();

    let textoPortapapeles = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        textoPortapapeles = await navigator.clipboard.readText();
      }
    } catch (error) {
      console.warn('No se pudo leer el portapapeles:', error);
      return;
    }

    if (!textoPortapapeles) return;

    if (isTextInputOrTextarea(targetEl)) {
      const start = selectionStart ?? targetEl.selectionStart ?? targetEl.value.length;
      const end = selectionEnd ?? targetEl.selectionEnd ?? start;
      const nextValue =
        targetEl.value.slice(0, start) + textoPortapapeles + targetEl.value.slice(end);
      setNativeInputValue(targetEl, nextValue, start + textoPortapapeles.length);
    } else if (targetEl?.isContentEditable) {
      targetEl.focus();
      document.execCommand('insertText', false, textoPortapapeles);
    }
  };

  const handleSeleccionarTodo = () => {
    if (!menu || !menu.isEditable) return;
    const { targetEl } = menu;
    cerrarMenu();

    if (isTextInputOrTextarea(targetEl)) {
      targetEl.focus();
      targetEl.select();
    } else if (targetEl?.isContentEditable) {
      targetEl.focus();
      const range = document.createRange();
      range.selectNodeContents(targetEl);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  };

  if (!menu) return null;

  const mostrarCortar = menu.isEditable && menu.hasSelection;
  const mostrarCopiar = menu.hasSelection;
  const mostrarPegar = menu.isEditable;
  const mostrarSeleccionarTodo = menu.isEditable;
  const hayAccionesArriba = mostrarCortar || mostrarCopiar || mostrarPegar;

  return createPortal(
    <div
      ref={menuRef}
      className="custom-context-menu"
      style={{ left: `${posicion.left}px`, top: `${posicion.top}px` }}
      role="menu"
      aria-label="Menú contextual"
      onMouseDown={(e) => e.preventDefault()}
    >
      {mostrarCortar && (
        <button
          type="button"
          className="custom-context-menu-item"
          role="menuitem"
          onClick={handleCortar}
        >
          <span className="custom-context-menu-item-left">
            <Scissors size={14} className="custom-context-menu-icon" />
            <span>Cortar</span>
          </span>
          <span className="custom-context-menu-shortcut">Ctrl+X</span>
        </button>
      )}

      {mostrarCopiar && (
        <button
          type="button"
          className="custom-context-menu-item"
          role="menuitem"
          onClick={handleCopiar}
        >
          <span className="custom-context-menu-item-left">
            <Copy size={14} className="custom-context-menu-icon" />
            <span>Copiar</span>
          </span>
          <span className="custom-context-menu-shortcut">Ctrl+C</span>
        </button>
      )}

      {mostrarPegar && (
        <button
          type="button"
          className="custom-context-menu-item"
          role="menuitem"
          onClick={handlePegar}
        >
          <span className="custom-context-menu-item-left">
            <ClipboardPaste size={14} className="custom-context-menu-icon" />
            <span>Pegar</span>
          </span>
          <span className="custom-context-menu-shortcut">Ctrl+V</span>
        </button>
      )}

      {hayAccionesArriba && mostrarSeleccionarTodo && (
        <div className="custom-context-menu-divider" role="separator" />
      )}

      {mostrarSeleccionarTodo && (
        <button
          type="button"
          className="custom-context-menu-item"
          role="menuitem"
          onClick={handleSeleccionarTodo}
        >
          <span className="custom-context-menu-item-left">
            <CheckSquare size={14} className="custom-context-menu-icon" />
            <span>Seleccionar todo</span>
          </span>
          <span className="custom-context-menu-shortcut">Ctrl+A</span>
        </button>
      )}
    </div>,
    document.body
  );
};

export default CustomContextMenu;
