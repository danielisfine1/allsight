// The integration fixture: the smallest app that has pages, robots.txt,
// sitemap.xml, llms.txt and an image. test/integration.ts adds the proxy or
// middleware from the README and builds it with each Next version.
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
