import './App.css';
import { Routes, Route, Navigate } from 'react-router-dom';
import AppLayout from '../../components/layout/AppLayout';
import ExpenseForm from '../InputForm/ExpenseForm';
import SignIn from '../SignIn/SignIn';
import IncomeForm from '../InputForm/IncomeForm';
import ExpenseDetails from '../Analytics/ExpenseDetails';
import Home from '../Home/Home';
import IncomeDetails from '../Analytics/IncomeDetails';
import MonthlyTally from '../Analytics/MonthlyTally';
import Analytics from '../Analytics/Analytics';
import Assets from '../Assets/Assets';
import ManageAssetLabels from '../Assets/ManageAssetLabels';
import ConstructionExpenseForm from '../InputForm/ConstructionExpenseForm';
import ConstructionExpenseDetails from '../Analytics/ConstructionExpenseDetails';
import ManageExpenseLabels from '../Labels/ManageExpenseLabels';
import ManageIncomeLabels from '../Labels/ManageIncomeLabels';
import ManageOnBehalf from '../OnBehalf/ManageOnBehalf';
import SnackbarWrapper from '../../components/SnackbarWrapper';

function App() {
  return (
    <>
      <Routes>
        <Route path="/page/login" element={<SignIn />} />
        <Route path="/" element={<Navigate to="/page/login" replace />} />
        <Route element={<AppLayout />}>
          <Route path="/page/home" element={<Home />} />
          <Route path="/page/expense" element={<ExpenseForm />} />
          <Route path="/page/construction" element={<ConstructionExpenseForm />} />
          <Route path="/page/income" element={<IncomeForm />} />
          <Route path="/page/expenseDetails" element={<ExpenseDetails />} />
          <Route path="/page/expenseDetails/construction" element={<ConstructionExpenseDetails />} />
          <Route path="/page/incomeDetails" element={<IncomeDetails />} />
          <Route path="/page/monthlyTally" element={<MonthlyTally />} />
          <Route path="/page/analytics" element={<Analytics />} />
          <Route path="/page/assets" element={<Assets />} />
          <Route path="/page/manageAssetLabels" element={<ManageAssetLabels />} />
          <Route path="/page/manageLabels/expense" element={<ManageExpenseLabels />} />
          <Route path="/page/manageLabels/income" element={<ManageIncomeLabels />} />
          <Route path="/page/manageOnBehalf" element={<ManageOnBehalf />} />
        </Route>
      </Routes>
      <SnackbarWrapper />
    </>
  );
}

export default App;
