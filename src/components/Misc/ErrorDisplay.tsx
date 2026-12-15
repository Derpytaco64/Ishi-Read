import { ReactNode } from "react";
import { ProcessedError } from "@/helpers/errorHandler";
import { useI18n } from "@/i18n/useI18n";
import errorStyles from "./assets/styles/thorium-web.error.module.css";

interface ErrorDisplayProps {
  error: ProcessedError;
  title?: string;
  // CLAUDE-ADDED: Overrides the error-type-derived message below. For failures the reader can
  // actually explain better than the HTTP status can -- specifically "you're offline and this book
  // isn't one of your downloads", which would otherwise surface as the generic network error and
  // read as though the app or the server were broken.
  message?: string;
  children?: ReactNode;
}

export const ErrorDisplay = ({
  error,
  title,
  message,
  children
}: ErrorDisplayProps) => {
  const { t } = useI18n();

  const getUserMessage = () => {
    if (message) return message;
    if (error.isNotFound()) return t("reader.app.errors.notFound");
    if (error.isAccessDenied()) return t("reader.app.errors.accessDenied");
    if (error.isNetwork()) return t("reader.app.errors.network");
    if (error.isServerError()) return t("reader.app.errors.serverError");
    if (error.isClientError()) return t("reader.app.errors.clientError");
    return t("reader.app.errors.generic");
  };

  return (
    <div className={ errorStyles.wrapper }>
      <h1 className={ errorStyles.title }>{ title || t("reader.app.errors.title") }</h1>
      <p className={ errorStyles.message }>{ getUserMessage() }</p>
      { children }
    </div>
  );
};
