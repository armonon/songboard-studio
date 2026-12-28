// Studio build stand-in for src/utils/seo.tsx: a title and a description, no business data.
import { Helmet } from 'react-helmet-async';

export function SEO({ title, description }) {
  return (
    <Helmet>
      <title>{title}</title>
      <meta name="description" content={description} />
    </Helmet>
  );
}
export const StructuredData = () => null;
