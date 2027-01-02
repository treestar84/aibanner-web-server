import Link from "next/link";
import { playStoreLink, siteLink } from "@/lib/public-links";
import type { ReactNode } from "react";
import styles from "./editorial.module.css";

type Section = "trends" | "burning" | "picks";

const navigation: { section: Section; href: string; label: string; en: string }[] = [
  { section: "trends", href: "/app", label: "실시간 소식", en: "Live" },
  { section: "burning", href: "/burning", label: "타는중", en: "Popular" },
  { section: "picks", href: "/expert-picks", label: "전문가픽", en: "Editor’s picks" },
];

// Server-only presentation shell: no data fetching, browser state, or global CSS.
export function EditorialShell({
  active,
  english = false,
  children,
}: {
  active: Section;
  english?: boolean;
  children: ReactNode;
}) {
  const prefix = english ? "/en" : "";
  return (
    <div className={styles.site}>
      <a className={styles.skipLink} href="#editorial-content">{english ? "Skip to content" : "본문으로 건너뛰기"}</a>
      <header className={styles.masthead}>
        <div className={styles.mastheadTop}>
          <p className={styles.mastheadNote}>{english ? <>AI news<br />and original sources</> : <>변화의 속도보다,<br />한 걸음 깊은 시선.</>}</p>
          <Link href={prefix + "/app"} prefetch={false} className={styles.brand} aria-label={english ? "VibeNow live news" : "VibeNow 실시간 소식"}>
            <span className={styles.brandMark} aria-hidden="true"><i /><i /><i /></span>
            <span>VibeNow<span className={styles.brandPeriod}>.</span></span>
          </Link>
          <p className={styles.edition}>DAILY BRIEF<span>AI, IN CONTEXT.</span></p>
        </div>
        <div className={styles.navRow}>
          <nav className={styles.nav} aria-label={english ? "Main navigation" : "주요 메뉴"}>
            {navigation.map(({ section, href, label, en }) => (
              <Link key={section} href={prefix + href} prefetch={false} aria-current={active === section ? "page" : undefined}>
                {english ? en : label}
              </Link>
            ))}
          </nav>
          <span className={styles.navCaption}>A LITTLE MORE CONTEXT.</span>
        </div>
      </header>
      <main id="editorial-content" className={styles.main} tabIndex={-1}>{children}</main>
      <footer className={styles.footer}>
        <Link href={prefix + "/app"} prefetch={false} className={styles.footerBrand}>VibeNow.</Link>
        <p>{english ? "One topic, multiple sources." : "하나의 키워드, 여러 개의 시선."}</p>
        <nav className={styles.support} aria-label={english ? "About VibeNow" : "서비스 안내"}>
          <a href={siteLink(english, "news")} rel="noreferrer">{english ? "News briefings" : "뉴스 브리핑"}</a>
          <a href={siteLink(english, "privacy")} rel="noreferrer">{english ? "Privacy" : "개인정보처리방침"}</a>
          <a href={siteLink(english, "contact")} rel="noreferrer">{english ? "Contact" : "문의"}</a>
        </nav>
      </footer>
    </div>
  );
}

export function AppCallout({ children, english = false }: { children: ReactNode; english?: boolean }) {
  return (
    <div className={styles.appCallout}>
      <div>
        <p>{children}</p>
        <span>{english ? "Android app availability varies by country. You can keep reading on the web." : "위젯·알림으로 매일 업데이트를 받아보세요"}</span>
      </div>
      <a className={styles.primaryLink} href={playStoreLink(english)} rel="noreferrer">
        {english ? "Check Google Play" : "앱 받기"} <span aria-hidden="true">↗</span>
      </a>
    </div>
  );
}
