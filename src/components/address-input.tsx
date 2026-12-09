"use client";

/**
 * Street-address text input with suggestions from /api/address (Geoapify).
 *
 * It is a normal text field first: whatever the visitor types is the value,
 * and the form works the same when suggestions are unavailable. Suggestions
 * follow the ARIA combobox pattern (arrow keys, Enter, Escape).
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { ADDRESS_QUERY_MIN, type AddressSuggestion } from '@/lib/address';

const DEBOUNCE_MS = 300;

interface AddressInputProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  name?: string;
  placeholder?: string;
  'data-testid'?: string;
}

export function AddressInput({ value, onChange, onBlur, name, placeholder, ...rest }: AddressInputProps) {
  const listId = useId();
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef<AbortController | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);

  const lookup = useCallback(async (q: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const res = await fetch(`/api/address?q=${encodeURIComponent(q)}`, { signal: controller.signal });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body = (await res.json()) as { suggestions?: AddressSuggestion[] };
      const next = Array.isArray(body.suggestions) ? body.suggestions : [];
      setSuggestions(next);
      setOpen(next.length > 0);
      setActive(-1);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setSuggestions([]);
      setOpen(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      request.current?.abort();
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    onChange(next);
    if (timer.current) clearTimeout(timer.current);
    if (next.trim().length < ADDRESS_QUERY_MIN) {
      request.current?.abort();
      setSuggestions([]);
      close();
      return;
    }
    timer.current = setTimeout(() => lookup(next), DEBOUNCE_MS);
  };

  const pick = (s: AddressSuggestion) => {
    if (timer.current) clearTimeout(timer.current);
    request.current?.abort();
    onChange(s.label);
    setSuggestions([]);
    close();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      // Escape closes the list so it never covers the fields below.
      if (open) e.stopPropagation();
      close();
      return;
    }
    if (!open || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === 'Enter' && active >= 0) {
      // Enter on a highlighted suggestion picks it instead of submitting the form.
      e.preventDefault();
      pick(suggestions[active]);
    }
  };

  return (
    <div className="relative">
      <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
      <Input
        name={name}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          onBlur?.();
          // Delay so a click on a suggestion registers before the list closes.
          setTimeout(close, 150);
        }}
        onFocus={() => {
          if (suggestions.length > 0) setOpen(true);
        }}
        autoComplete="off"
        placeholder={placeholder}
        className="pl-10"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        data-testid={rest['data-testid']}
      />
      {open && (
        <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-md border bg-white shadow-lg" data-testid="address-suggestions">
          <ul id={listId} role="listbox" aria-label="Address suggestions">
            {suggestions.map((s, i) => (
              <li
                key={s.label}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                // onMouseDown, not onClick: it fires before the input's blur closes the list.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(s);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn('cursor-pointer px-3 py-2 text-sm', i === active ? 'bg-gray-100' : 'hover:bg-gray-50')}
              >
                <strong>{s.line1}</strong>
                {s.line2 ? <small className="ml-1 text-muted-foreground">{s.line2}</small> : null}
              </li>
            ))}
          </ul>
          <p className="border-t px-3 py-1 text-right text-[10px] text-muted-foreground">
            Powered by{' '}
            {/* preventDefault on mousedown keeps the input focused so the list stays open for the click. */}
            <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer" className="underline" tabIndex={-1} onMouseDown={(e) => e.preventDefault()}>
              Geoapify
            </a>
          </p>
        </div>
      )}
    </div>
  );
}
