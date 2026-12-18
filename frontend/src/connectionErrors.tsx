import { useState } from 'react';

/**
 * Turns a raw connection error from the Go side (pgx's wording, wrapped in
 * our own prefixes) into one plain sentence. Returns null when the error is
 * not a recognised connection problem, e.g. an SQL error, which is already
 * written for people.
 */
export function describeConnectionError(raw: string): string | null {
  const text = raw.trim();
  if (!text) {
    return null;
  }

  const user = /for user "([^"]+)"/.exec(text)?.[1];
  const address = /dial tcp ([^:\s]+:\d+)/.exec(text)?.[1] ?? hostPort(text);

  if (/SQLSTATE 28P01|password authentication failed/i.test(text)) {
    return user ? `Wrong password for user "${user}".` : 'The password was rejected.';
  }
  if (/no password supplied|password is empty|server requested .*password/i.test(text)) {
    return 'The server asks for a password, and none is saved for this connection.';
  }
  if (/SQLSTATE 3D000/i.test(text) || /database "[^"]+" does not exist/i.test(text)) {
    const database = /database "([^"]+)" does not exist/i.exec(text)?.[1];
    return database ? `Database "${database}" doesn't exist on this server.` : "The database doesn't exist on this server.";
  }
  if (/SQLSTATE 28000|no pg_hba\.conf entry/i.test(text)) {
    return 'The server doesn\'t accept connections from this machine for this user (see its pg_hba.conf).';
  }
  if (/role "[^"]+" does not exist/i.test(text)) {
    const role = /role "([^"]+)" does not exist/i.exec(text)?.[1];
    return `User "${role}" doesn't exist on this server.`;
  }
  if (/connection refused/i.test(text)) {
    return address ? `Nothing is accepting connections at ${address}. Is the server running?` : 'The server refused the connection. Is it running?';
  }
  if (/no such host|server misbehaving|Name or service not known/i.test(text)) {
    const host = /lookup ([^\s:]+)/.exec(text)?.[1];
    return host ? `Can't find the host "${host}".` : "Can't find the server's host name.";
  }
  if (/i\/o timeout|deadline exceeded|timed out|timeout/i.test(text) && /connect|dial/i.test(text)) {
    return address ? `${address} didn't answer in time.` : "The server didn't answer in time.";
  }
  if (/network is unreachable|no route to host/i.test(text)) {
    return address ? `${address} can't be reached from this machine.` : "The server can't be reached from this machine.";
  }
  if (/tls|ssl/i.test(text) && /connect|handshake|server refused|negotiat/i.test(text)) {
    return 'The secure (SSL) connection failed. Check the SSL mode for this connection.';
  }
  if (/keyring/i.test(text)) {
    return "Couldn't read the saved password from the system keyring.";
  }
  if (/too many connections|SQLSTATE 53300/i.test(text)) {
    return 'The server has too many connections open right now.';
  }
  return null;
}

function hostPort(text: string) {
  const match = /\(?(\d{1,3}(?:\.\d{1,3}){3}|[\w.-]+):(\d{2,5})\)?/.exec(text);
  return match ? `${match[1]}:${match[2]}` : undefined;
}

/**
 * An error message: the plain-language summary when there is one, with the
 * original text one click away.
 */
export function ErrorMessage({ message, className = 'message error' }: { message: string; className?: string }) {
  const [showDetails, setShowDetails] = useState(false);
  const summary = describeConnectionError(message);

  if (!summary) {
    return <div className={className}>{message}</div>;
  }
  return (
    <div className={`${className} friendly-error`}>
      <span>{summary}</span>
      <button type="button" className="link-button" onClick={() => setShowDetails((current) => !current)}>
        {showDetails ? 'Hide details' : 'Details'}
      </button>
      {showDetails && <pre className="error-details">{message}</pre>}
    </div>
  );
}
