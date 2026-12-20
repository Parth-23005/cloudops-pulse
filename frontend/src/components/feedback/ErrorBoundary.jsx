import { Component } from 'react';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Unhandled UI error', { message: error?.message, componentStack: info?.componentStack });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="page-content">
          <div className="state-panel error" role="alert">
            <strong>Something went wrong while rendering this page.</strong>
            <p>{this.state.error?.message ?? 'Unexpected application error'}</p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                this.setState({ error: null });
                window.location.assign('/');
              }}
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
