import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BookOpen } from 'lucide-react';
import { baseURL } from '../api/axiosInstance';
import Markdown from '../components/Markdown';
import { DrawLine, Reveal } from '../ui/motion';
import { Spinner } from '../ui/page';

/** One of the project's own study guides, cited by questions and study plans. Public: shared reports link here too. */
export default function GuidePage() {
  const { slug } = useParams();
  const [guide, setGuide] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    setGuide(null);
    setError(false);
    fetch(`${baseURL}/public/guides/${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => live && setGuide(j.data))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [slug]);

  useEffect(() => {
    if (guide?.title) document.title = `${guide.title} · InterviewAI`;
  }, [guide]);

  if (error) {
    return (
      <div className="mx-auto grid min-h-[60vh] max-w-3xl place-items-center text-center">
        <div>
          <p className="label">Study guide</p>
          <h1 className="display-lg mt-6">Guide not found</h1>
          <p className="mt-5 text-[15px] text-ink-400">This study guide does not exist or is no longer available.</p>
        </div>
      </div>
    );
  }
  if (!guide) return <Spinner label="Opening the guide" />;

  return (
    <article className="grid gap-10 pb-16 lg:grid-cols-12">
      <aside className="lg:col-span-3">
        <div className="lg:sticky lg:top-24">
          <p className="label flex items-center gap-2">
            <BookOpen className="h-3.5 w-3.5 text-volt-400" aria-hidden="true" /> InterviewAI study guide
          </p>
          <DrawLine className="mt-4" />
        </div>
      </aside>
      <Reveal className="min-w-0 max-w-[72ch] lg:col-span-8" y={40}>
        <Markdown source={guide.markdown} />
      </Reveal>
    </article>
  );
}
