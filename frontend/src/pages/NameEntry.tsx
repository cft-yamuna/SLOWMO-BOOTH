import { useState, type FormEvent } from 'react';

/** Page 2 — capture the guest's name (required, used in filenames + display). */
export default function NameEntry({
  onContinue,
  onBack,
}: {
  onContinue: (name: string) => void;
  onBack: () => void;
}) {
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);

  const trimmed = value.trim();
  const invalid = trimmed.length === 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (invalid) return;
    onContinue(trimmed);
  }

  return (
    <div className="flex h-full w-full items-center justify-center px-6">
      <form
        onSubmit={submit}
        className="glass animate-fade-up w-full max-w-md p-10 text-center"
      >
        <h2 className="heading-serif text-4xl sm:text-5xl">Enter Your Name</h2>
        <p className="mt-3 text-white/55">We'll personalize your slow-motion memory.</p>

        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="Your Name"
          maxLength={40}
          className="mt-8 w-full rounded-2xl border border-white/15 bg-white/5 px-5 py-4 text-center text-xl text-white placeholder:text-white/30 outline-none transition focus:border-gold/60 focus:bg-white/10"
        />

        {touched && invalid && (
          <p className="mt-3 text-sm text-red-300">Please enter your name to continue.</p>
        )}

        <button type="submit" disabled={invalid} className="btn-primary mt-8 w-full">
          Continue
        </button>

        <button
          type="button"
          onClick={onBack}
          className="mt-4 text-sm text-white/40 transition hover:text-white/70"
        >
          ← Back
        </button>
      </form>
    </div>
  );
}
