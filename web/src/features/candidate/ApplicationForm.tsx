import { useState } from 'react';
import type { CandidateApi } from '../../api/candidate';
import type { Application } from '../../api/types';
import { Alert, Button, Card, Checkbox, Field, Input, Select } from '../../components/ui';
import { useAction } from '../../hooks/useAction';

const DISTRICTS = Array.from({ length: 30 }, (_, i) => i + 1);

/** The draft form: details, preferences, accessibility, photo, then submit (locks the form). */
export function ApplicationForm({ api, app, onChange }: { api: CandidateApi; app: Application; onChange: () => void }) {
  const [name, setName] = useState(app.name ?? '');
  const [dob, setDob] = useState(app.dob ? app.dob.slice(0, 10) : '');
  const [districts, setDistricts] = useState<number[]>(app.districts.length === 3 ? app.districts : [1, 2, 3]);
  const [accessibility, setAccessibility] = useState(app.needsAccessibility);
  const [scribe, setScribe] = useState(app.needsScribe);
  const [waiver, setWaiver] = useState(app.feeWaiver);
  const { busy, feedback, run } = useAction();

  const duplicate = new Set(districts).size !== 3;
  const setChoice = (i: number, d: number) => setDistricts(districts.map((x, j) => (j === i ? d : x)));

  const input = () => ({ name, dob, districts, needsAccessibility: accessibility, needsScribe: scribe, feeWaiver: waiver });
  const save = () => run(async () => {
    await api.save(input());
    onChange();
    return 'Saved.';
  });
  const photo = (file?: File) => file && run(async () => {
    await api.uploadPhoto(file);
    onChange();
    return 'Photo uploaded.';
  });
  const submit = () => run(async () => {
    if (!confirm('After submitting you can no longer change the form. Submit now?')) return;
    await api.save(input()); // submit what is on screen, even if "Save draft" wasn't pressed
    await api.submit();
    onChange();
    return 'Application submitted.';
  });

  return (
    <Card title="Application form" actions={<span className="muted">Saved as a draft until you submit</span>}>
      <div className="form-grid">
        <Field label="Full name (as on your ID)"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Date of birth"><Input type="date" value={dob} onChange={(e) => setDob(e.target.value)} /></Field>
      </div>
      <h3>Exam district preferences</h3>
      <div className="form-grid three">
        {[0, 1, 2].map((i) => (
          <Field key={i} label={`Choice ${i + 1}`}>
            <Select value={districts[i]} onChange={(e) => setChoice(i, Number(e.target.value))}>
              {DISTRICTS.map((d) => <option key={d} value={d}>District {d}</option>)}
            </Select>
          </Field>
        ))}
      </div>
      {duplicate && <p className="warn">Choose three different districts.</p>}
      <h3>Needs and fee</h3>
      <div className="stack">
        <Checkbox label="I need a ground-floor seat" checked={accessibility} onChange={setAccessibility} />
        <Checkbox label="I need a scribe" checked={scribe} onChange={setScribe} />
        <Checkbox label="I am eligible for a fee waiver" checked={waiver} onChange={setWaiver} />
      </div>
      <h3>Photo</h3>
      <Field label="JPEG or PNG, up to 500 KB" hint={app.photoVersion ? `Uploaded (version ${app.photoVersion})` : 'Required before submitting'}>
        <Input type="file" accept="image/jpeg,image/png" onChange={(e) => photo(e.target.files?.[0])} />
      </Field>
      <div className="row">
        <Button variant="secondary" busy={busy} onClick={save}>Save draft</Button>
        <Button busy={busy} disabled={duplicate || !app.photoVersion} onClick={submit}>Submit application</Button>
      </div>
      <Alert feedback={feedback} />
    </Card>
  );
}
