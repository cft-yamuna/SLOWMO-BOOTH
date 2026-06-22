import { useCallback, useEffect, useState } from 'react';
import type { Step } from './types';
import Welcome from './pages/Welcome';
import NameEntry from './pages/NameEntry';
import Camera from './pages/Camera';
import Processing from './pages/Processing';
import Output from './pages/Output';
import { useProcessing } from './hooks/useProcessing';

/**
 * The booth state machine. The recording is processed in the BACKGROUND while
 * the guest types their name, so the wait is hidden:
 *
 *   welcome -> camera -> name -> [processing] -> output
 *                  └ render starts here ──┘
 *
 * After the name screen we jump straight to the output if the render already
 * finished; otherwise we show the processing screen until it does.
 */
export default function App() {
  const [step, setStep] = useState<Step>('welcome');
  const [name, setName] = useState('');
  const proc = useProcessing();

  const restart = useCallback(() => {
    proc.reset();
    setName('');
    setStep('welcome');
  }, [proc]);

  // If the background render finishes (or fails) while we're waiting on the
  // processing screen, move on: done -> output, error stays to show the message.
  useEffect(() => {
    if (step === 'processing' && proc.status === 'done' && proc.filename) {
      setStep('output');
    }
  }, [step, proc.status, proc.filename]);

  return (
    <div className="booth-bg h-full w-full overflow-hidden">
      {step === 'welcome' && <Welcome onStart={() => setStep('camera')} />}

      {step === 'camera' && (
        <Camera
          onCaptured={() => {
            proc.start();    // kick off the background render...
            setStep('name'); // ...and let the guest type while it runs
          }}
        />
      )}

      {step === 'name' && (
        <NameEntry
          onContinue={(value) => {
            setName(value);
            // Skip the wait entirely if the render already finished.
            setStep(proc.status === 'done' && proc.filename ? 'output' : 'processing');
          }}
        />
      )}

      {step === 'processing' && (
        <Processing
          name={name}
          message={proc.message}
          progress={proc.progress}
          elapsed={proc.elapsed}
          done={proc.status === 'done'}
          error={proc.error}
        />
      )}

      {step === 'output' && proc.filename && (
        <Output name={name} filename={proc.filename} onRestart={restart} />
      )}
    </div>
  );
}
