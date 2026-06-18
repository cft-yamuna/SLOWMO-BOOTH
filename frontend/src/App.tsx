import { useCallback, useState } from 'react';
import type { Step } from './types';
import Welcome from './pages/Welcome';
import NameEntry from './pages/NameEntry';
import Camera from './pages/Camera';
import Processing from './pages/Processing';
import Output from './pages/Output';

/**
 * The booth is a simple linear state machine:
 *   welcome -> name -> camera -> processing -> output -> (restart)
 */
export default function App() {
  const [step, setStep] = useState<Step>('welcome');
  const [name, setName] = useState('');
  const [filename, setFilename] = useState<string | null>(null);

  const restart = useCallback(() => {
    setName('');
    setFilename(null);
    setStep('welcome');
  }, []);

  return (
    <div className="booth-bg h-full w-full overflow-hidden">
      {step === 'welcome' && <Welcome onStart={() => setStep('name')} />}

      {step === 'name' && (
        <NameEntry
          onContinue={(value) => {
            setName(value);
            setStep('camera');
          }}
          onBack={() => setStep('welcome')}
        />
      )}

      {step === 'camera' && (
        <Camera
          name={name}
          onProcessing={() => setStep('processing')}
        />
      )}

      {step === 'processing' && (
        <Processing
          name={name}
          onDone={(file) => {
            setFilename(file);
            setStep('output');
          }}
        />
      )}

      {step === 'output' && filename && (
        <Output name={name} filename={filename} onRestart={restart} />
      )}
    </div>
  );
}
