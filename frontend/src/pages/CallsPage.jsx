import CallHistoryList from "../components/calls/CallHistoryList";

const CallsPage = () => (
  <main className="min-h-screen bg-base-200 pt-20 px-4 pb-8">
    <div className="mx-auto max-w-3xl rounded-xl bg-base-100 p-5 shadow-lg sm:p-8">
      <CallHistoryList />
    </div>
  </main>
);

export default CallsPage;
